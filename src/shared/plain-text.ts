// Each rule flattens one markdown construct; applied in order they turn a
// message into a single line of plain text.
const RULES: [RegExp, string][] = [
  [/```[\s\S]*?```/gu, " "],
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
