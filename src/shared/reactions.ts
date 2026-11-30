import { plainText } from "@/shared/plain-text";
import type {
  BotItem,
  FileItem,
  Item,
  Reaction,
  UserItem,
} from "@/shared/types";

// Reactions work like tapbacks in Messages: anyone in a chat can put one
// emoji on a message, choosing another replaces it, and choosing the same
// one again takes it off. These are the pure parts the app, the bots' tools
// and every place that shows a chat share.

/** What the picker offers first, like Messages: love, like, dislike, a laugh, emphasis and a question. */
export const TAPBACKS = ["❤️", "👍", "👎", "😂", "‼️", "❓"] as const;

export type Reactable = UserItem | BotItem | FileItem;

/** Messages take reactions: yours, a bot's once it's written, and files bots send. */
export const canReact = (item: Item): item is Reactable =>
  item.kind === "user" ||
  item.kind === "file" ||
  (item.kind === "bot" && !item.streaming);

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The first emoji in some text, whole (skin tones, flags, families, keycaps), or null if there's none. */
export function firstEmoji(text: string): string | null {
  for (const { segment } of graphemes.segment(text)) {
    if (EMOJI.test(segment)) {
      return segment;
    }
  }
  return null;
}

/** What models sometimes send instead of the emoji itself (":+1:", "heart"). */
const NAMED: Record<string, string> = {
  heart: "❤️",
  love: "❤️",
  "+1": "👍",
  like: "👍",
  "thumbs up": "👍",
  thumbsup: "👍",
  "-1": "👎",
  dislike: "👎",
  "thumbs down": "👎",
  thumbsdown: "👎",
  laugh: "😂",
  haha: "😂",
  joy: "😂",
  emphasis: "‼️",
  "!!": "‼️",
  question: "❓",
  "?": "❓",
};
const NAME_NOISE = /[:_]+/gu;

/** The emoji meant by a model's input: the emoji in it, or one it names. */
export const emojiOf = (input: string): string | null =>
  firstEmoji(input) ??
  NAMED[input.replace(NAME_NOISE, " ").trim().toLowerCase()] ??
  null;

/**
 * The reactions once someone reacts: the human, or the bot `botId`. Their
 * earlier one is replaced, or taken away when `emoji` is null. Reacting with
 * the one they already have changes nothing, so bots reading the chat see
 * it just as before.
 */
export function withReaction(
  reactions: readonly Reaction[] | undefined,
  change: { emoji: string | null; botId?: string; at: number }
): Reaction[] {
  const all = reactions ?? [];
  const mine = all.find((reaction) => reaction.botId === change.botId);
  if (mine && mine.emoji === change.emoji) {
    return [...all];
  }
  const others = all.filter((reaction) => reaction.botId !== change.botId);
  if (!change.emoji) {
    return others;
  }
  return [
    ...others,
    {
      emoji: change.emoji,
      ...(change.botId ? { botId: change.botId } : {}),
      at: change.at,
    },
  ];
}

/** The human's reaction to a message, if they reacted. */
export const humanReaction = (item: Item) =>
  item.reactions?.find((reaction) => !reaction.botId);

/**
 * Reactions as they stack on a message: one per emoji, in the order each
 * emoji first appeared, with everyone who chose it.
 */
export function byEmoji(reactions: readonly Reaction[] = []) {
  const stacks = new Map<string, Reaction[]>();
  for (const reaction of reactions) {
    stacks.set(reaction.emoji, [
      ...(stacks.get(reaction.emoji) ?? []),
      reaction,
    ]);
  }
  return [...stacks].map(([emoji, who]) => ({ emoji, who }));
}

const QUOTE_CHARS = 60;

/** A message's start on one line, for a line about a reaction to it. */
export function quoteOf(item: Reactable, limit = QUOTE_CHARS) {
  const text = item.kind === "file" ? item.file.name : plainText(item.text);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/**
 * The message a bot's reaction is for, from a chat's items, oldest first:
 * the newest message by someone else with `words` in it, else the one its
 * turn answers, else the newest by someone else.
 */
export function reactionTarget(
  items: readonly Item[],
  {
    self,
    words,
    answering,
  }: { self: string; words?: string; answering?: string }
): Reactable | undefined {
  const others = items.filter(
    (item): item is Reactable =>
      canReact(item) && !("botId" in item && item.botId === self)
  );
  const wanted = words?.trim().toLowerCase();
  const quoted = wanted
    ? others.findLast((item) =>
        (item.kind === "file" ? item.file.name : item.text)
          .toLowerCase()
          .includes(wanted)
      )
    : undefined;
  return (
    quoted ?? others.find((item) => item.id === answering) ?? others.at(-1)
  );
}
