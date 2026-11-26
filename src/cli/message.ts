import { MAX_MESSAGE_CHARS } from "@/shared/local-api";

// The message `ngb ask` and `ngb tell` send: the words given, the text piped
// in, or both (`npm test 2>&1 | ngb ask QA "why does this fail?"`), where the
// piped text rides along as a code block under the question.

/** What fstat says stdin is. */
export type StdinKind = "pipe" | "file" | "socket" | "terminal" | "other";

/**
 * Shell pipes and redirected files always carry input. A socket (how Node and
 * some CI runners hand over stdin) may never close, so it's only read when
 * there's no other message; reading it then can't hang a script that has one.
 */
export const readsStdin = (kind: StdinKind, hasWords: boolean) =>
  kind === "pipe" || kind === "file" || (kind === "socket" && !hasWords);

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
/** Colors and cursor moves (CSI) and titles and links (OSC) that tools print for terminals. */
const ESCAPES = new RegExp(
  `${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}[@-Z\\\\-_]`,
  "gu"
);
const CRLF = /\r\n/gu;
const BACKTICK_RUN = /`{3,}/gu;
/** Room kept for the fence and the note about what was cut. */
const WRAPPING_CHARS = 200;

/** Piped output as a terminal would have shown it: no escape codes, and only the last redraw of each line. */
export function cleanOutput(text: string) {
  return text
    .replace(ESCAPES, "")
    .replace(CRLF, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n")
    .trim();
}

/** Keeps the end, where test runners and builds put what went wrong, cutting at a line break. */
export function keepEnd(text: string, limit: number) {
  if (text.length <= limit) {
    return text;
  }
  const start = text.length - limit;
  const lineStart = text.indexOf("\n", start);
  const from =
    lineStart >= 0 && lineStart - start < 200 ? lineStart + 1 : start;
  return `[${from.toLocaleString("en-US")} earlier characters cut]\n${text.slice(from)}`;
}

/** A fence longer than any run of backticks inside, so the block can't end early. */
function fenced(text: string) {
  const longest = Math.max(
    2,
    ...Array.from(text.matchAll(BACKTICK_RUN), ([run]) => run.length)
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

export function composeMessage(words: readonly string[], piped: string | null) {
  const said = words.join(" ").trim();
  const input = piped === null ? "" : cleanOutput(piped);
  if (!input) {
    return said;
  }
  if (!said) {
    return keepEnd(input, MAX_MESSAGE_CHARS - WRAPPING_CHARS);
  }
  const room = MAX_MESSAGE_CHARS - said.length - WRAPPING_CHARS;
  return `${said}\n\n${fenced(keepEnd(input, Math.max(room, 1000)))}`;
}
