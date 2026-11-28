// Bots thank each other and say "on it" like people do. Between bots that's
// a whole model turn for nothing: the one thanked has nothing to add. So a
// message that only acknowledges is delivered without waking anyone.

/**
 * Who the thanks are for ("thanks Sam") or what for ("for the update"), a
 * few words at most, so a request can't hide in it.
 */
const FOR_WHAT =
  "(?: [\\w'-]+)?(?: for(?: (?:the|that|your|this|all))?(?: [\\w'-]+){1,3})?";

/** Phrases that only acknowledge, once lowercased and stripped of punctuation. */
const ACKNOWLEDGING = new RegExp(
  `^(?:${[
    `(?:many |big )?thanks?(?: (?:a lot|so much|again|heaps|a ton))?${FOR_WHAT}`,
    `thank you(?: (?:so much|very much|again))?${FOR_WHAT}`,
    "thx",
    "ty",
    "tysm",
    `cheers${FOR_WHAT}`,
    "much appreciated",
    "appreciated",
    "appreciate it",
    "ok(?:ay)?",
    "k",
    "kk",
    "got it",
    "gotcha",
    "on it",
    "will do",
    "sounds good",
    "sounds great",
    "great",
    "perfect",
    "cool",
    "nice",
    "awesome",
    "excellent",
    "(?:great|nice|good) (?:work|job|stuff)",
    "well done",
    "noted",
    "roger(?: that)?",
    "ack(?:nowledged)?",
    "understood",
    "no problem",
    "no worries",
    "np",
    "you're welcome",
    "youre welcome",
    "anytime",
    "sure",
    "sure thing",
    "all good",
    "will keep (?:that|it) in mind",
  ].join("|")})$`,
  "u"
);

/** Longer than this, a message has more to say than thanks. */
const MAX_LENGTH = 80;
const MENTION = /@[\w.-]+/gu;
/** Anything that isn't a letter, digit, apostrophe or space: punctuation and emoji. */
const NOT_WORDS = /[^\p{L}\p{N}' ]+/gu;
const SPACES = /\s+/gu;
const PHRASE_BREAK = /[,.!;:\n]+/u;

/**
 * Whether a message between bots only acknowledges ("Thanks!", "On it 👍",
 * "@Researcher thanks for the summary"), so nobody needs to answer it.
 * Anything with a question, a request or news in it isn't one.
 */
export function isAcknowledgement(text: string): boolean {
  const trimmed = text.replace(MENTION, " ").trim();
  if (trimmed.length > MAX_LENGTH || trimmed.includes("?")) {
    return false;
  }
  const phrases = trimmed
    .split(PHRASE_BREAK)
    .map((phrase) =>
      phrase.toLowerCase().replace(NOT_WORDS, " ").replace(SPACES, " ").trim()
    )
    .filter(Boolean);
  // A bare emoji (👍) leaves no words at all, and only acknowledges too.
  return phrases.every((phrase) => ACKNOWLEDGING.test(phrase));
}
