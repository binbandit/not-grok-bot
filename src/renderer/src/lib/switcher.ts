// How the quick switcher (⌘K) finds what's typed: a chat, a bot, a project,
// a setting or an action. Pure, so it's tested on its own.

/** What a switcher row can be found by. */
export type Findable = {
  title: string;
  /** Other words it answers to: a bot's job, its project, what a settings tab holds. */
  keywords?: string;
};

const WORD_START = /[\s\-_/·.,:()]+/u;

const words = (text: string) => text.split(WORD_START).filter(Boolean);

/** Whether every letter of `query` appears in `text` in order ("rc" in "repo Chief"). */
function inOrder(text: string, query: string) {
  let at = 0;
  for (const letter of query) {
    at = text.indexOf(letter, at);
    if (at === -1) {
      return false;
    }
    at++;
  }
  return true;
}

/** How well one typed word matches, from the strongest kind of match down; 0 for none. */
function wordScore(title: string, keywords: string, word: string) {
  if (title === word) {
    return 100;
  }
  if (title.startsWith(word)) {
    return 90;
  }
  if (words(title).some((part) => part.startsWith(word))) {
    return 80;
  }
  if (title.includes(word)) {
    return 60;
  }
  if (words(keywords).some((part) => part.startsWith(word))) {
    return 50;
  }
  if (keywords.includes(word)) {
    return 35;
  }
  // Initials and skipped letters, only for words long enough to mean something.
  if (word.length >= 2 && inOrder(title, word)) {
    return 20;
  }
  return 0;
}

/**
 * How well `entry` matches `query`, or 0 for not at all. Every word typed has
 * to match somewhere; the weakest of them sets the score.
 */
export function matchScore(entry: Findable, query: string) {
  const typed = words(query.trim().toLowerCase());
  if (typed.length === 0) {
    return 1;
  }
  const title = entry.title.toLowerCase();
  const keywords = (entry.keywords ?? "").toLowerCase();
  // The whole query as typed (spaces and all) beats its words one by one.
  const whole = wordScore(title, keywords, query.trim().toLowerCase());
  const each = Math.min(
    ...typed.map((word) => wordScore(title, keywords, word))
  );
  return Math.max(whole, each);
}

/**
 * The entries matching `query`, best first. Entries that match as well as
 * each other keep the order they came in, so callers list what matters most
 * (waiting chats, recent ones) first.
 */
export function rank<T extends Findable>(entries: T[], query: string) {
  return entries
    .map((entry, order) => ({ entry, order, score: matchScore(entry, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ entry }) => entry);
}
