import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTerminal } from "@/computer/terminal";
import type { TerminalEntry } from "@/shared/types";
import { commandEnvOf } from "@/shell-env";

const terminal = createTerminal(() => undefined);
const options = { cwd: tmpdir(), timeoutMs: 5000 };

test("a command that leaves something running in the background still returns", async () => {
  const started = Date.now();
  const result = await terminal.run("bot", "sleep 30 & echo started", options);
  expect(result.output).toContain("started");
  expect(result.exitCode).toBe(0);
  expect(Date.now() - started).toBeLessThan(2000);
  terminal.killAll();
});

test("a timeout stops the command and everything it started", async () => {
  const result = await terminal.run("bot", "sleep 30", {
    ...options,
    timeoutMs: 300,
  });
  expect(result.timedOut).toBe(true);
});

test("stopping the run kills the command", async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  const started = Date.now();
  await terminal.run("bot", "sleep 30", {
    ...options,
    signal: controller.signal,
  });
  expect(Date.now() - started).toBeLessThan(3000);
});

test("a command asked for after Stop never starts", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ngb-terminal-"));
  const seen: string[] = [];
  const watched = createTerminal((entry) => seen.push(entry.command));
  await expect(
    watched.run("bot", "touch started", {
      ...options,
      cwd: folder,
      signal: AbortSignal.abort(),
    })
  ).rejects.toThrow("stopped");
  expect(existsSync(join(folder, "started"))).toBe(false);
  expect(seen).toEqual([]);
});

test("color codes are left out of what a command prints", async () => {
  // What `bun test` prints when the environment asks for color (FORCE_COLOR).
  const result = await terminal.run(
    "bot",
    String.raw`printf '\033[0m\033[1mbun test \033[0m\033[2m(v1.4.5)\033[0m\n\033[32m2 pass\033[0m\n\033]0;title\007done'`,
    options
  );
  expect(result.output).toBe("bun test (v1.4.5)\n2 pass\ndone");
});

const TOKEN = ["shell", "token", "4Rk9"].join("-");
/** The human's environment as shell-env.ts would hand it over, with one secret. */
const humanEnvironment = () =>
  Promise.resolve({
    env: commandEnvOf(process.env, { GREETING: "hello", API_TOKEN: TOKEN }),
    secrets: [{ name: "API_TOKEN", value: TOKEN }],
    login: false,
  });

test("commands run with the human's environment, and their secrets never show in what's printed", async () => {
  const seen: TerminalEntry[] = [];
  const human = createTerminal((entry) => seen.push(entry), humanEnvironment);
  const result = await human.run(
    "bot",
    `printf '%s %s' "$GREETING" "$API_TOKEN"; echo ' ${TOKEN}'`,
    options
  );
  expect(result.output).toBe(
    "hello {{secret:API_TOKEN}} {{secret:API_TOKEN}}\n"
  );
  expect(JSON.stringify([seen, human.log()])).not.toContain(TOKEN);
});

test("a secret printed in two parts is masked, and no part of it shows while it streams", async () => {
  const seen: string[] = [];
  const human = createTerminal(
    (entry) => seen.push(entry.output),
    humanEnvironment
  );
  const result = await human.run(
    "bot",
    `printf '%s' "\${API_TOKEN:0:6}"; sleep 0.3; printf '%s done' "\${API_TOKEN:6}"`,
    options
  );
  expect(result.output).toBe("{{secret:API_TOKEN}} done");
  expect(seen.some((output) => output.includes(TOKEN.slice(0, 6)))).toBe(false);
});
