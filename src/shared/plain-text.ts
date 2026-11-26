// Each rule flattens one markdown construct; applied in order they turn a
// message into a single line of plain text.
const RULES: [RegExp, string][] = [
  [/```[\s\S]*?```/gu, " "],
  // Horizontal rules and table dividers carry no words.
  [/^(?=(?:[^\n*_-]*[*_-]){3})[\t |:*_-]+$/gmu, " "],
  [/!\[(?<alt>[^\]]*)\]\([^)]*\)/gu, "$<alt>"],
  [/\[(?<label>[^\]]+)\]\([^)]*\)/gu, "$<label>"],
  [/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gmu, ""],
  [/(?<mark>\*\*|__|~~)(?<inner>.+?)\k<mark>/gu, "$<inner>"],
  [
    /(?<before>^|[^\w*])[*_](?<inner>\S(?:.*?\S)?)[*_](?=[^\w*]|$)/gu,
    "$<before>$<inner>",
  ],
  [/`(?<code>[^`]+)`/gu, "$<code>"],
  [/\|/gu, " "],
  [/\s+/gu, " "],
];

/** Flattens chat markdown into one line of plain text for previews and notifications. */
export function plainText(markdown: string): string {
  return RULES.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    markdown
  ).trim();
}

const CODE_BLOCK = /```[\s\S]*?```/gu;
/** Lines that start a block of their own: list items, headings, quotes and table rows. */
const BLOCK_START = /^\s{0,3}(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|>|\|)/u;
const HEADING = /^\s{0,3}#{1,6}\s/u;
const SENTENCE_END = /[.!?:;…]$/u;

/**
 * Chat markdown as something to say out loud. Code is skipped, and each
 * heading, list item, table row and paragraph ends in a pause, while a
 * paragraph that merely wraps onto the next line reads straight through.
 */
export function spokenText(markdown: string): string {
  const blocks: string[][] = [];
  let previous = "";
  for (const line of markdown.replace(CODE_BLOCK, "\n").split("\n")) {
    const current = blocks.at(-1);
    const wraps =
      previous.trim() !== "" &&
      !(BLOCK_START.test(line) || HEADING.test(previous));
    if (current && wraps) {
      current.push(line);
    } else {
      blocks.push([line]);
    }
    previous = line;
  }
  return blocks
    .map((lines) => plainText(lines.join("\n")))
    .filter(Boolean)
    .map((text) => (SENTENCE_END.test(text) ? text : `${text}.`))
    .join(" ");
}
