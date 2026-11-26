// Your own messages show as typed, except fenced code blocks (pasted code, or
// output piped in with `ngb ask`), which show as code.

export type Segment = { code: boolean; text: string; at: number };

const FENCE = /^(?<ticks>`{3,})[^`]*$/u;
const EDGE_NEWLINES = /^\n+|\n+$/gu;

/** Splits a message into text and the code blocks fenced inside it. An unclosed fence runs to the end. */
export function splitFences(text: string): Segment[] {
  const segments: Segment[] = [];
  const lines = text.split("\n");
  let buffer: string[] = [];
  let at = 0;
  let start = 0;
  let open: string | null = null;
  const flush = (code: boolean) => {
    const body = buffer.join("\n");
    const trimmed = code ? body : body.replace(EDGE_NEWLINES, "");
    if (trimmed || code) {
      segments.push({ code, text: trimmed, at: start });
    }
    buffer = [];
  };
  for (const line of lines) {
    const ticks = FENCE.exec(line.trimEnd())?.groups?.ticks;
    if (open === null && ticks) {
      flush(false);
      open = ticks;
      start = at;
    } else if (
      open !== null &&
      ticks &&
      ticks.length >= open.length &&
      line.trim() === ticks
    ) {
      flush(true);
      open = null;
      start = at + line.length + 1;
    } else {
      buffer.push(line);
    }
    at += line.length + 1;
  }
  flush(open !== null);
  return segments;
}
