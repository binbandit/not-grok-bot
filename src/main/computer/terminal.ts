import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { TerminalEntry } from "@/shared/types";

// Runs bot commands in the workspace and keeps a short log for the computer view.

const LOG_SIZE = 200;
const OUTPUT_LIMIT = 40_000;

const shell = (): [string, string[]] =>
  process.platform === "win32"
    ? ["cmd.exe", ["/d", "/s", "/c"]]
    : // A login shell picks up the user's PATH even when the app was opened from Finder.
      [existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh", ["-lc"]];

export function createTerminal(onEntry: (entry: TerminalEntry) => void) {
  const log: TerminalEntry[] = [];

  function run(
    botId: string,
    command: string,
    options: { cwd: string; timeoutMs: number; signal?: AbortSignal }
  ) {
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
      });
      let timedOut = false;
      let lastFlush = 0;

      const append = (chunk: Buffer) => {
        entry.output = (entry.output + chunk.toString("utf8")).slice(
          -OUTPUT_LIMIT
        );
        // Stream output to the view, but no faster than ~10 updates a second.
        if (Date.now() - lastFlush > 100) {
          lastFlush = Date.now();
          onEntry({ ...entry });
        }
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);

      const kill = () => child.kill("SIGTERM");
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, options.timeoutMs);
      options.signal?.addEventListener("abort", kill, { once: true });

      const finish = (exitCode: number | null) => {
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
      child.on("close", (code) => finish(code));
    });
  }

  return { run, log: () => [...log] };
}

export type Terminal = ReturnType<typeof createTerminal>;
