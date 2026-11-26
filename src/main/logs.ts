import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

// A small main-process log at <userData>/logs/main.log, for diagnosing problems
// after the fact. When it reaches ~5 MB it moves to main.log.1 (replacing the
// one before), so the two never take more than ~10 MB. It records what went
// wrong and where, never what anyone said: callers pass errors and states, not
// message text, and anything shaped like a key or token is masked on the way in.

export const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LINE_CHARS = 4000;

type Level = "info" | "warn" | "error";

/** Whether a line of `incoming` bytes must start a fresh file rather than grow this one past `limit`. */
export const shouldRotate = (current: number, incoming: number, max: number) =>
  current > 0 && current + incoming > max;

const SECRETS: [RegExp, string][] = [
  // sk-…, sk-proj-…, sk-ant-…, pk-…, rk-… style API keys.
  [/\b(?:sk|pk|rk)-[\w-]{8,}/gu, "[redacted]"],
  [/\bBearer\s+[\w.~+/-]+=*/giu, "Bearer [redacted]"],
  // key=value and "key": "value" pairs that name a credential.
  [
    /\b(?<name>[\w-]*(?:api[_-]?key|token|secret|password|authorization)[\w-]*)(?<sep>["']?\s*[:=]\s*["']?)[^\s"',;}]+/giu,
    "$<name>$<sep>[redacted]",
  ],
];

/** Masks anything that looks like a credential. */
export const redact = (text: string) =>
  SECRETS.reduce(
    (masked, [pattern, replacement]) => masked.replace(pattern, replacement),
    text
  );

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

export const log = {
  info: (scope: string, message: string) => write("info", scope, message),
  warn: (scope: string, message: string) => write("warn", scope, message),
  /** An Error's stack goes on the lines below the message. */
  error: (scope: string, message: string, error?: unknown) =>
    write(
      "error",
      scope,
      error === undefined
        ? message
        : error instanceof Error
          ? `${message}\n${error.stack ?? error.message}`
          : `${message}: ${String(error)}`
    ),
};
