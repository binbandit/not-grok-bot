import type { DiffLine } from "@/shared/types";

// A line diff for the card that shows the human a bot's draft of a mod or
// theme.css before it loads: unified-diff hunks with a little context.

const CONTEXT = 3;
/** Past this many cells the middle of a big rewrite is shown as removed, then added. */
const MAX_TABLE = 1_000_000;
const LAST_NEWLINE = /\n$/u;

type Op = { kind: "add" | "remove" | "context"; text: string };

const splitLines = (text: string) =>
  text === "" ? [] : text.replace(LAST_NEWLINE, "").split("\n");

/** The edit script between two lists of lines: shared ends, then an LCS of the middle. */
function edits(before: string[], after: string[]): Op[] {
  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    before[start] === after[start]
  ) {
    start++;
  }
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before.at(-1 - end) === after.at(-1 - end)
  ) {
    end++;
  }
  const old = before.slice(start, before.length - end);
  const now = after.slice(start, after.length - end);
  const context = (lines: string[]) =>
    lines.map((text): Op => ({ kind: "context", text }));
  return [
    ...context(before.slice(0, start)),
    ...middle(old, now),
    ...context(before.slice(before.length - end)),
  ];
}

function middle(old: string[], now: string[]): Op[] {
  const removeAll = old.map((text): Op => ({ kind: "remove", text }));
  const addAll = now.map((text): Op => ({ kind: "add", text }));
  if (
    old.length === 0 ||
    now.length === 0 ||
    old.length * now.length > MAX_TABLE
  ) {
    return [...removeAll, ...addAll];
  }
  // lengths[i][j]: the longest common run of old[i..] and now[j..].
  const width = now.length + 1;
  const lengths = new Uint32Array((old.length + 1) * width);
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) {
      lengths[i * width + j] =
        old[i] === now[j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(
              lengths[(i + 1) * width + j] ?? 0,
              lengths[i * width + j + 1] ?? 0
            );
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length && j < now.length) {
    if (old[i] === now[j]) {
      ops.push({ kind: "context", text: old[i] ?? "" });
      i++;
      j++;
    } else if (
      (lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0)
    ) {
      ops.push({ kind: "remove", text: old[i] ?? "" });
      i++;
    } else {
      ops.push({ kind: "add", text: now[j] ?? "" });
      j++;
    }
  }
  return [...ops, ...removeAll.slice(i), ...addAll.slice(j)];
}

/**
 * What changed from `before` (null for a new file) to `after`, as hunks with a
 * few lines of context and `@@ -a,b +c,d @@` headers (a new file is just its
 * lines), plus the counts.
 */
export function diffLines(
  before: string | null,
  after: string
): { lines: DiffLine[]; added: number; removed: number } {
  const ops = edits(splitLines(before ?? ""), splitLines(after));
  const changed = ops.flatMap((op, index) =>
    op.kind === "context" ? [] : [index]
  );
  const lines: DiffLine[] = [];
  let at = 0;
  while (at < changed.length) {
    // A hunk runs from one change to the next until there's a long unchanged stretch.
    const first = changed[at] ?? 0;
    let last = first;
    while (
      at + 1 < changed.length &&
      (changed[at + 1] ?? 0) - last <= CONTEXT * 2 + 1
    ) {
      at++;
      last = changed[at] ?? last;
    }
    at++;
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(ops.length, last + CONTEXT + 1);
    const earlier = ops.slice(0, from);
    const hunk = ops.slice(from, to);
    const oldStart = earlier.filter((op) => op.kind !== "add").length;
    const newStart = earlier.filter((op) => op.kind !== "remove").length;
    const oldCount = hunk.filter((op) => op.kind !== "add").length;
    const newCount = hunk.filter((op) => op.kind !== "remove").length;
    // A new file is one long addition; a header saying so is noise.
    if (before !== null) {
      lines.push({
        kind: "hunk",
        text: `@@ -${oldCount ? oldStart + 1 : oldStart},${oldCount} +${newCount ? newStart + 1 : newStart},${newCount} @@`,
      });
    }
    for (const op of hunk) {
      lines.push({
        kind: op.kind,
        text: `${op.kind === "add" ? "+" : op.kind === "remove" ? "-" : " "}${op.text}`,
      });
    }
  }
  return {
    lines,
    added: ops.filter((op) => op.kind === "add").length,
    removed: ops.filter((op) => op.kind === "remove").length,
  };
}
