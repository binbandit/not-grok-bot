import { describe, expect, test } from "bun:test";
import {
  byEmoji,
  canReact,
  emojiOf,
  firstEmoji,
  reactionTarget,
  withReaction,
} from "@/shared/reactions";
import type { Item } from "@/shared/types";

describe("firstEmoji", () => {
  test("takes a whole emoji, however many code points it is", () => {
    expect(firstEmoji("👍🏽 nice")).toBe("👍🏽");
    expect(firstEmoji("go 🇳🇿")).toBe("🇳🇿");
    expect(firstEmoji("1️⃣")).toBe("1️⃣");
    expect(firstEmoji("👩‍👩‍👧")).toBe("👩‍👩‍👧");
    expect(firstEmoji("‼️")).toBe("‼️");
  });

  test("finds none in plain text", () => {
    expect(firstEmoji("thumbs up")).toBeNull();
    expect(firstEmoji("123 #")).toBeNull();
    expect(firstEmoji("")).toBeNull();
  });
});

test("a model's name for an emoji means that emoji", () => {
  expect(emojiOf(":+1:")).toBe("👍");
  expect(emojiOf("Thumbs_Up")).toBe("👍");
  expect(emojiOf("heart")).toBe("❤️");
  expect(emojiOf("❤️")).toBe("❤️");
  expect(emojiOf("sad")).toBeNull();
});

describe("withReaction", () => {
  const heart = { emoji: "❤️", at: 1 };
  const botLaugh = { emoji: "😂", botId: "b1", at: 2 };

  test("one each: reacting again replaces yours and leaves the rest", () => {
    expect(withReaction(undefined, { emoji: "👍", at: 5 })).toEqual([
      { emoji: "👍", at: 5 },
    ]);
    expect(withReaction([heart, botLaugh], { emoji: "👍", at: 5 })).toEqual([
      botLaugh,
      { emoji: "👍", at: 5 },
    ]);
    expect(withReaction([heart], { emoji: "👍", botId: "b1", at: 5 })).toEqual([
      heart,
      { emoji: "👍", botId: "b1", at: 5 },
    ]);
  });

  test("the same one again changes nothing, and null takes it off", () => {
    expect(withReaction([heart, botLaugh], { emoji: "❤️", at: 9 })).toEqual([
      heart,
      botLaugh,
    ]);
    expect(
      withReaction([heart, botLaugh], { emoji: null, botId: "b1", at: 9 })
    ).toEqual([heart]);
  });
});

test("reactions stack by emoji, with everyone who chose it", () => {
  expect(
    byEmoji([
      { emoji: "👍", at: 1 },
      { emoji: "😂", botId: "b1", at: 2 },
      { emoji: "👍", botId: "b2", at: 3 },
    ])
  ).toEqual([
    {
      emoji: "👍",
      who: [
        { emoji: "👍", at: 1 },
        { emoji: "👍", botId: "b2", at: 3 },
      ],
    },
    { emoji: "😂", who: [{ emoji: "😂", botId: "b1", at: 2 }] },
  ]);
});

describe("reactionTarget", () => {
  const items: Item[] = [
    {
      id: "u1",
      conversationId: "c",
      createdAt: 1,
      kind: "user",
      text: "Book the 10am table",
      attachments: [],
    },
    {
      id: "o1",
      conversationId: "c",
      createdAt: 2,
      kind: "bot",
      botId: "other",
      text: "Otter fact: they hold hands",
    },
    {
      id: "u2",
      conversationId: "c",
      createdAt: 3,
      kind: "user",
      text: "thanks",
      attachments: [],
    },
    {
      id: "me",
      conversationId: "c",
      createdAt: 4,
      kind: "bot",
      botId: "self",
      text: "Booked",
    },
    {
      id: "s1",
      conversationId: "c",
      createdAt: 5,
      kind: "bot",
      botId: "other",
      text: "Still writ",
      streaming: true,
    },
  ];

  test("is the newest message by someone else, finished", () => {
    expect(reactionTarget(items, { self: "self" })?.id).toBe("u2");
  });

  test("words pick an earlier one, and the turn's own message comes before the newest", () => {
    expect(
      reactionTarget(items, { self: "self", words: "OTTER fact" })?.id
    ).toBe("o1");
    expect(reactionTarget(items, { self: "self", answering: "u1" })?.id).toBe(
      "u1"
    );
    // Words that match nothing fall back rather than fail: the turn ends either way.
    expect(reactionTarget(items, { self: "self", words: "pizza" })?.id).toBe(
      "u2"
    );
  });

  test("never one's own message, nor anything but messages", () => {
    expect(reactionTarget(items.slice(3), { self: "self" })).toBeUndefined();
    expect(
      canReact({
        id: "e",
        conversationId: "c",
        createdAt: 1,
        kind: "event",
        botId: null,
        icon: "info",
        text: "Paused",
      })
    ).toBe(false);
  });
});
