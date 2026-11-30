import type { ExecFileException } from "node:child_process";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { placeFor } from "@/agent/approvals";
import { redact } from "@/redact";
import { plainWords, readsOnly } from "@/shared/approval-rules";
import type { Bot, Routine, WatchCheck } from "@/shared/types";
import { commandEnvironment } from "@/shell-env";
import type { Store } from "@/store";

// Most routine runs find nothing new, and each one is a full model turn. A
// routine can watch instead: before a scheduled run the app runs its watch
// commands itself (no model), in the bot's folder, and fingerprints what they
// print. The bot only wakes when that differs from what it saw at its last
// run, so an unchanged check costs nothing and posts nothing. Watch commands
// must be ones the approval rules run without asking (they only look), and
// they run as plain words, with no shell in between.

/** At most this many commands per routine. */
export const WATCH_LIMIT = 5;
const TIMEOUT_MS = 60_000;
const OUTPUT_LIMIT = 8 * 1024 * 1024;
const REASON_LIMIT = 200;

/** A routine's watch as written: one command per line, blank lines dropped. */
export const watchCommands = (lines: readonly string[]) =>
  lines.map((line) => line.trim()).filter(Boolean);

/** Why the app can't run these on its own, or null when every one only looks. */
export function watchProblem(
  commands: readonly string[],
  cwd: string
): string | null {
  if (commands.length > WATCH_LIMIT) {
    return `Watch with at most ${WATCH_LIMIT} commands.`;
  }
  const place = placeFor(cwd);
  const asks = commands.find((command) => !readsOnly(command, place));
  return asks === undefined
    ? null
    : `\`${asks}\` would need approval to run, so it can't run on its own. Watch with commands that only look, like gh pr list, gh run list or git log, with no pipes or &&.`;
}

/** The same commands and the same output give the same fingerprint, and anything else a new one. */
export const fingerprintOf = (
  commands: readonly string[],
  outputs: readonly string[]
) =>
  createHash("sha256")
    .update(JSON.stringify(commands.map((command, i) => [command, outputs[i]])))
    .digest("hex");

/** Why a watch command failed, in a line: its own last words, or what went wrong running it. */
function reasonOf(error: ExecFileException, stderr: string, program: string) {
  const said = stderr.trim().split("\n").at(-1)?.trim();
  const reason =
    error.code === "ENOENT"
      ? `${program} isn't installed`
      : error.killed
        ? "it didn't answer within a minute"
        : error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          ? "it printed too much"
          : said || error.message;
  return redact(reason).slice(0, REASON_LIMIT);
}

/** Runs one command that only looks; resolves with what it printed. */
function runOne(command: string, cwd: string, env: Record<string, string>) {
  const [program = "", ...args] = plainWords(command) ?? [];
  return new Promise<string>((resolve, reject) => {
    execFile(
      program,
      args,
      {
        cwd,
        env,
        timeout: TIMEOUT_MS,
        maxBuffer: OUTPUT_LIMIT,
        encoding: "utf8",
      },
      (error, stdout, stderr) =>
        error
          ? reject(new Error(reasonOf(error, stderr, program)))
          : resolve(stdout)
    );
  });
}

export type WatchOutcome = { fingerprint: string } | { error: string };

/** Runs a routine's watch in `cwd` and fingerprints what it printed (stdout only: gh's notices go to stderr). */
export async function runWatch(
  commands: readonly string[],
  cwd: string
): Promise<WatchOutcome> {
  // Checked again on every run: the folder's links or the rules may have changed since it was saved.
  const problem = watchProblem(commands, cwd);
  if (problem) {
    return { error: problem };
  }
  try {
    // With the human's environment, so gh sees their token as in their terminal.
    const { env } = await commandEnvironment();
    const outputs = await Promise.all(
      commands.map((command) => runOne(command, cwd, env))
    );
    return { fingerprint: fingerprintOf(commands, outputs) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * After a check: what the routine keeps, and whether its bot wakes. A failed
 * check never wakes it (the next tick tries again). A changed fingerprint does,
 * and is only taken as seen once that run finishes (see afterRun). Until then
 * the same output doesn't wake the bot again while it's `busy` (that run is
 * waiting or running); once it's idle, a run that failed, was stopped or never
 * ran wakes it again.
 */
export function afterCheck(
  watched: WatchCheck | undefined,
  outcome: WatchOutcome,
  { at, busy }: { at: number; busy: boolean }
): { watched: WatchCheck; wake: boolean } {
  if ("error" in outcome) {
    return { watched: { ...watched, at, error: outcome.error }, wake: false };
  }
  const { seen, waking } = watched ?? {};
  const { fingerprint } = outcome;
  if (fingerprint === seen) {
    return { watched: { at, seen }, wake: false };
  }
  return {
    watched: { at, seen, waking: fingerprint },
    wake: !(busy && fingerprint === waking),
  };
}

/** After a run that finished: what woke the bot is now what it has seen. */
export function afterRun(watched: WatchCheck | undefined) {
  if (!watched?.waking) {
    return watched;
  }
  const { waking, ...rest } = watched;
  return { ...rest, seen: waking };
}

const sameCommands = (a: readonly string[] = [], b: readonly string[] = []) =>
  a.length === b.length && a.every((command, i) => command === b[i]);

/** Decides, before each scheduled run, whether a routine's bot needs waking. */
export function createRoutineWatch(deps: {
  store: Store;
  workspaceFor: (bot: Bot) => { root: string };
  /** Queues a real run (the runner's runRoutine). */
  wake: (routine: Routine) => void;
  /** Whether a bot has no turn running or waiting. */
  isIdle: (botId: string) => boolean;
}) {
  const { store } = deps;
  return {
    /** A routine came due: routines without a watch wake as they always have. */
    async due(routine: Routine) {
      const commands = routine.watch ?? [];
      const bot = store.bots.get(routine.botId);
      if (commands.length === 0 || !bot) {
        deps.wake(routine);
        return;
      }
      const outcome = await runWatch(commands, deps.workspaceFor(bot).root);
      const latest = store.routines.get(routine.id);
      // Switched off or given other commands while it looked: the next tick looks again.
      if (!(latest?.enabled && sameCommands(latest.watch, commands))) {
        return;
      }
      const next = afterCheck(latest.watched, outcome, {
        at: Date.now(),
        busy: !deps.isIdle(bot.id),
      });
      const saved = store.routines.put({ ...latest, watched: next.watched });
      if (next.wake) {
        deps.wake(saved);
      }
    },
  };
}
