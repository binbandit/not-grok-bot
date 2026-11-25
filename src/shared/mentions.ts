const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Finds `@Name` mentions of the given bots in text, in the order they appear.
 * Names may contain spaces ("@Chief of Staff"), so longer names win when one
 * name is a prefix of another.
 */
export function findMentions<T extends { id: string; name: string }>(
  text: string,
  bots: readonly T[]
): T[] {
  const lower = text.toLowerCase();
  const found: { bot: T; at: number }[] = [];
  const taken = new Set<number>();
  for (const bot of [...bots].sort((a, b) => b.name.length - a.name.length)) {
    const needle = `@${bot.name.toLowerCase()}`;
    for (
      let at = lower.indexOf(needle);
      at !== -1;
      at = lower.indexOf(needle, at + 1)
    ) {
      const after = lower[at + needle.length];
      const boundary = after === undefined || !WORD_CHAR.test(after);
      if (boundary && !taken.has(at)) {
        for (let i = at; i < at + needle.length; i++) {
          taken.add(i);
        }
        found.push({ bot, at });
        break;
      }
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ bot }) => bot);
}

/** Splits text into plain and mention segments for rendering. */
export function splitMentions(
  text: string,
  names: readonly string[]
): { text: string; mention: boolean; at: number }[] {
  if (names.length === 0) {
    return [{ text, mention: false, at: 0 }];
  }
  const escaped = [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  const pattern = new RegExp(
    `@(?:${escaped.join("|")})(?![\\p{L}\\p{N}_])`,
    "giu"
  );
  const parts: { text: string; mention: boolean; at: number }[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) {
      parts.push({
        text: text.slice(last, match.index),
        mention: false,
        at: last,
      });
    }
    parts.push({ text: match[0], mention: true, at: match.index });
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    parts.push({ text: text.slice(last), mention: false, at: last });
  }
  return parts;
}
