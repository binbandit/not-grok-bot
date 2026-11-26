import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeLog, formatLine, log, openLog, shouldRotate } from "@/logs";
import { redact } from "@/redact";

const dirs: string[] = [];
afterEach(() => {
  closeLog();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a line that would push the file past the limit starts a new one", () => {
  expect(shouldRotate(0, 900, 100)).toBe(false);
  expect(shouldRotate(60, 40, 100)).toBe(false);
  expect(shouldRotate(60, 41, 100)).toBe(true);
});

test("the log rotates into main.log.1, keeping one older file", () => {
  const dir = mkdtempSync(join(tmpdir(), "ngb-logs-"));
  dirs.push(dir);
  const file = openLog(dir, 250);
  for (const n of [1, 2, 3, 4, 5]) {
    log.info("test", `entry ${n} ${"x".repeat(60)}`);
  }
  const current = readFileSync(file, "utf8");
  const older = readFileSync(`${file}.1`, "utf8");
  expect(current).toContain("entry 5");
  expect(older).toContain("entry 3");
  expect(older).not.toContain("entry 1");
  expect(Buffer.byteLength(current)).toBeLessThanOrEqual(250);
});

test("keys and tokens are masked", () => {
  expect(redact("Incorrect API key provided: sk-proj-abc123DEF456")).toBe(
    "Incorrect API key provided: [redacted]"
  );
  expect(redact("Authorization: Bearer eyJhbGciOi.payload.sig")).not.toContain(
    "eyJ"
  );
  expect(redact('{"api_key": "abc123", "model": "gpt"}')).toBe(
    '{"api_key": "[redacted]", "model": "gpt"}'
  );
  expect(redact("x-portkey-api-key=pk_live_9")).toBe(
    "x-portkey-api-key=[redacted]"
  );
  expect(redact("Codex stopped (exit 1).")).toBe("Codex stopped (exit 1).");
});

test("entries start at column 0 and stack frames are indented", () => {
  const line = formatLine(
    "error",
    "turn",
    "Failed\n    at run (runner.ts:1)",
    new Date(Date.UTC(2026, 10, 26, 9, 14))
  );
  expect(line).toBe(
    "2026-11-26T09:14:00.000Z ERROR [turn] Failed\n        at run (runner.ts:1)\n"
  );
});
