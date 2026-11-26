import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { createTerminal } from "@/computer/terminal";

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
