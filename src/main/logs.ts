import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { failureSummary } from "@/errors";
import { redact } from "@/redact";

// A small main-process log at <userData>/logs/main.log, for diagnosing problems
// after the fact. When it reaches ~5 MB it moves to main.log.1 (replacing the
// one before), so the two never take more than ~10 MB. It records what went
// wrong and where, never what anyone said: callers pass errors and states, not
// message text, an error is kept as a short summary (never a provider's
// response), and anything shaped like a key or token is masked on the way in.

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LINE_CHARS = 4000;

type Level = "info" | "warn" | "error";

/** Whether a line of `incoming` bytes must start a fresh file rather than grow this one past `limit`. */
export const shouldRotate = (current: number, incoming: number, max: number) =>
  current > 0 && current + incoming > max;

export function formatLine(
  level: Level,
  scope: string,
  message: string,
  at: Date
) {
  const text = redact(message).slice(0, LINE_CHARS);
  // Continuation lines (stack frames) are indented so each entry starts at column 0.
  return `${at.toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${text.replaceAll("\n", "\n    ")}\n`;
}

let file: string | null = null;
let size = 0;
let limit = MAX_LOG_BYTES;

/** Starts logging to `dir`/main.log and returns its path. */
export function openLog(dir: string, maxBytes = MAX_LOG_BYTES) {
  mkdirSync(dir, { recursive: true });
  file = join(dir, "main.log");
  size = existsSync(file) ? statSync(file).size : 0;
  limit = maxBytes;
  return file;
}

/** Stops writing, e.g. right before the log's folder is deleted. */
export function closeLog() {
  file = null;
}

export const logFile = () => file;

function write(level: Level, scope: string, message: string) {
  if (!file) {
    return;
  }
  const line = formatLine(level, scope, message, new Date());
  const bytes = Buffer.byteLength(line);
  // Logging must never take the app down with it.
  try {
    if (shouldRotate(size, bytes, limit)) {
      renameSync(file, `${file}.1`);
      size = 0;
    }
    appendFileSync(file, line);
    size += bytes;
  } catch {
    // The disk is full or the folder is gone; there's nowhere better to say so.
  }
}

const STACK_FRAME = /^\s+at /u;

/** Where an error came from, without its message (the stack's first line repeats it). */
const stackFrames = (error: unknown) =>
  error instanceof Error && error.stack
    ? error.stack
        .split("\n")
        .filter((line) => STACK_FRAME.test(line))
        .map((line) => `\n${line.trim()}`)
        .join("")
    : "";

export const log = {
  info: (scope: string, message: string) => write("info", scope, message),
  warn: (scope: string, message: string) => write("warn", scope, message),
  /** The error's summary follows the message, and its stack frames go on the lines below. */
  error: (scope: string, message: string, error?: unknown) =>
    write(
      "error",
      scope,
      error === undefined
        ? message
        : `${message}: ${failureSummary(error)}${stackFrames(error)}`
    ),
};
