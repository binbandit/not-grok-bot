import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { TerminalEntry } from "@/shared/types";

// Runs bot commands in the workspace and keeps a short log for the computer view.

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

const shell = (): [string, string[]] =>
  process.platform === "win32"
    ? ["cmd.exe", ["/d", "/s", "/c"]]
    : // A login shell picks up the user's PATH even when the app was opened from Finder.
      [existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh", ["-lc"]];

/** After the shell exits, how long to wait for its last output before answering. */
const OUTPUT_DRAIN_MS = 150;
const KILL_GRACE_MS = 2000;

export function createTerminal(onEntry: (entry: TerminalEntry) => void) {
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

  function run(
    botId: string,
    command: string,
    options: { cwd: string; timeoutMs: number; signal?: AbortSignal }
  ) {
    // An abort that already fired won't fire again for the listener below, so
    // a command asked for after Stop must not start at all.
    if (options.signal?.aborted) {
      return Promise.reject(
        new Error("The turn was stopped, so the command didn't run.")
      );
    }
    const entry: TerminalEntry = {
      id: randomUUID(),
      botId,
      command,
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
      const [program, args] = shell();
      const child = spawn(program, [...args, command], {
        cwd: options.cwd,
        env: process.env,
        detached: true,
      });
      if (child.pid) {
        groups.add(child.pid);
      }
      let timedOut = false;
      let lastFlush = 0;
      let finished = false;

      // Output keeps streaming into the log after the command returns (a dev server started with &).
      const append = (chunk: Buffer) => {
        // Cleaned as a whole, so a code split across two chunks still goes.
        entry.output = (entry.output + chunk.toString("utf8"))
          .replace(ESCAPE_CODES, "")
          .slice(-OUTPUT_LIMIT);
        // Stream output to the view, but no faster than ~10 updates a second.
        if (Date.now() - lastFlush > 100) {
          lastFlush = Date.now();
          onEntry({ ...entry });
        }
      };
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
        entry.exitCode = exitCode;
        onEntry({ ...entry });
        done({ output: entry.output, exitCode, timedOut });
      };
      child.on("error", (error) => {
        entry.output += `\n${error.message}`;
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
