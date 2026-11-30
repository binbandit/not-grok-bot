import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { maskSecrets, secretMasker } from "@/redact";
import type { TerminalEntry } from "@/shared/types";
import type { CommandEnvironment } from "@/shell-env";
import { commandEnvironment } from "@/shell-env";

// Runs bot commands in the workspace and keeps a short log for the computer view.
//
// Commands get the human's own environment (see shell-env.ts) but always run
// in zsh, whatever shell the human uses: the approval rules read a command as
// zsh would (plainWords), and another shell reads the same text differently.
// fish takes \' inside single quotes as an escaped quote, so
// `echo 'a\' '; rm -rf build; echo ' 'b\' ''`, plain words to zsh, runs rm in fish.
// What a command prints has the environment's secrets masked before anything
// (the model, the chat, the computer view) sees it; the command itself gets
// the real values.

const LOG_SIZE = 200;
const OUTPUT_LIMIT = 40_000;

/**
 * Terminal escape codes: colors, cursor moves, window titles. Tools print them
 * when they think someone's watching or the environment asks (FORCE_COLOR).
 * The computer view shows plain text, and a model would only pay for them.
 */
const ESCAPE_CODES =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: every escape code starts with the ESC control character.
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/gu;

/**
 * zsh, as a plain shell when it has the human's environment already. A
 * login one would rebuild PATH from the system's list first (path_helper)
 * and put what the human added behind it; it's only for when their shell
 * couldn't be read, to find Homebrew and the like at all.
 */
const shell = (login: boolean): [string, string[]] =>
  process.platform === "win32"
    ? ["cmd.exe", ["/d", "/s", "/c"]]
    : [existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh", [login ? "-lc" : "-c"]];

/** After the shell exits, how long to wait for its last output before answering. */
const OUTPUT_DRAIN_MS = 150;
const KILL_GRACE_MS = 2000;

export function createTerminal(
  onEntry: (entry: TerminalEntry) => void,
  /** The unit tests hand in their own, so they never read the human's shell. */
  environment: () => Promise<CommandEnvironment> = commandEnvironment
) {
  const log: TerminalEntry[] = [];
  // Every command runs in its own process group, so a timeout, a Stop or quitting
  // the app takes down whatever it started, background servers included.
  const groups = new Set<number>();

  const killGroup = (pid: number) => {
    const signal = (name: NodeJS.Signals) => {
      try {
        process.kill(-pid, name);
      } catch {
        // Already gone.
      }
    };
    signal("SIGTERM");
    setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS).unref();
    groups.delete(pid);
  };

  async function run(
    botId: string,
    command: string,
    options: { cwd: string; timeoutMs: number; signal?: AbortSignal }
  ) {
    const stopped = () =>
      new Error("The turn was stopped, so the command didn't run.");
    // An abort that already fired won't fire again for the listener below, so
    // a command asked for after Stop must not start at all.
    if (options.signal?.aborted) {
      throw stopped();
    }
    // Only the first command after launch waits here, for the human's shell to be read.
    const { env, secrets, login } = await environment();
    if (options.signal?.aborted) {
      throw stopped();
    }
    const masker = secretMasker(secrets);
    const entry: TerminalEntry = {
      id: randomUUID(),
      botId,
      command: maskSecrets(command, secrets),
      output: "",
      exitCode: null,
      startedAt: Date.now(),
    };
    log.push(entry);
    log.splice(0, Math.max(0, log.length - LOG_SIZE));
    onEntry(entry);

    return new Promise<{
      output: string;
      exitCode: number | null;
      timedOut: boolean;
    }>((done) => {
      const [program, args] = shell(login);
      const child = spawn(program, [...args, command], {
        cwd: options.cwd,
        env,
        detached: true,
      });
      if (child.pid) {
        groups.add(child.pid);
      }
      let timedOut = false;
      let lastFlush = 0;
      let finished = false;

      // Output keeps streaming into the log after the command returns (a dev server started with &).
      let settled = "";
      const append = (chunk: string) => {
        // Masked as it comes, then cleaned as a whole, so an escape code split
        // across two chunks still goes.
        settled = (settled + masker.push(chunk))
          .replace(ESCAPE_CODES, "")
          .slice(-OUTPUT_LIMIT);
        entry.output = settled;
        // Stream output to the view, but no faster than ~10 updates a second.
        if (Date.now() - lastFlush > 100) {
          lastFlush = Date.now();
          onEntry({ ...entry });
        }
      };
      // Decoded per stream, so a character split between two chunks stays whole.
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", append);
      child.stderr.on("data", append);

      const kill = () => {
        if (child.pid) {
          killGroup(child.pid);
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, options.timeoutMs);
      options.signal?.addEventListener("abort", kill, { once: true });

      const finish = (exitCode: number | null) => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", kill);
        // What's held back can't be a whole secret, and the command is done, so it shows.
        entry.output = (settled + masker.held())
          .replace(ESCAPE_CODES, "")
          .slice(-OUTPUT_LIMIT);
        entry.exitCode = exitCode;
        onEntry({ ...entry });
        done({ output: entry.output, exitCode, timedOut });
      };
      child.on("error", (error) => {
        append(`\n${error.message}`);
        finish(127);
      });
      // Answer when the shell itself exits: waiting for every pipe to close would hang
      // forever on anything it left running in the background.
      child.on("exit", (code) => {
        setTimeout(() => finish(code), OUTPUT_DRAIN_MS);
      });
      child.on("close", () => {
        if (child.pid) {
          groups.delete(child.pid);
        }
      });
    });
  }

  return {
    run,
    log: () => [...log],
    /** Stops everything any command started; for when the app quits. */
    killAll() {
      for (const pid of [...groups]) {
        killGroup(pid);
      }
    },
  };
}

export type Terminal = ReturnType<typeof createTerminal>;
