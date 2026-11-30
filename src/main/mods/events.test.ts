import { expect, test } from "bun:test";
import { addBot } from "@/bots";
import { createEventFeed } from "@/mods/events";
import type { Events } from "@/shared/api";
import type { ModEvents } from "@/shared/ngb";
import type { Bot } from "@/shared/types";
import { directConversationId, openStore } from "@/store";

type Delivered = { [E in keyof ModEvents]: [E, ModEvents[E]] }[keyof ModEvents];

/** A store whose emits go through the feed, as main's do, and what the feed delivered. */
function setup(since = 0) {
  const delivered: Delivered[] = [];
  let feed: ReturnType<typeof createEventFeed> | null = null;
  const store = openStore(":memory:", (event, payload) =>
    feed?.(event, payload)
  );
  const { bot } = addBot(store, {
    name: "Researcher",
    role: "Digs into anything",
    instructions: "",
    mark: { color: "blue", shape: "circle" },
  });
  feed = createEventFeed(
    store,
    (event, payload) => delivered.push([event, payload] as Delivered),
    since
  );
  const emit = <K extends keyof Events>(event: K, payload: Events[K]) =>
    feed?.(event, payload);
  return { store, bot, delivered, emit };
}

test("a message goes out once it's finished, and only once", () => {
  const { store, bot, delivered } = setup();
  const conversationId = directConversationId(bot.id);
  store.items.put({
    id: "u1",
    conversationId,
    createdAt: 1,
    kind: "user",
    text: "Find flights",
    attachments: [],
  });
  const reply = {
    id: "b1",
    conversationId,
    createdAt: 2,
    kind: "bot" as const,
    botId: bot.id,
    text: "Look",
    streaming: true,
  };
  store.items.put(reply);
  store.items.put({ ...reply, text: "Looking now", streaming: false });
  // A reaction saves it again.
  store.items.put({
    ...reply,
    text: "Looking now",
    streaming: false,
    reactions: [{ emoji: "👍", at: 3 }],
  });

  expect(
    delivered.map(([event, payload]) => [
      event,
      "text" in payload && payload.text,
    ])
  ).toEqual([
    ["message", "Find flights"],
    ["message", "Looking now"],
  ]);
  const [, first] = delivered[0] ?? [];
  expect(first).toMatchObject({
    from: null,
    conversation: { id: conversationId, kind: "direct", name: "Researcher" },
  });
  const [, second] = delivered[1] ?? [];
  expect(second).toMatchObject({ from: { id: bot.id, name: "Researcher" } });
});

test("a reaction on a message from before mods started doesn't make it news", () => {
  const { store, bot, delivered } = setup(10);
  store.items.put({
    id: "old",
    conversationId: directConversationId(bot.id),
    createdAt: 5,
    kind: "user",
    text: "Find flights",
    attachments: [],
    reactions: [{ emoji: "👍", botId: bot.id, at: 12 }],
  });
  expect(delivered).toEqual([]);
});

test("a turn's end carries everything the bot said in it", () => {
  const { store, bot, delivered, emit } = setup();
  const conversationId = directConversationId(bot.id);
  emit("snapshot", { working: { [conversationId]: [bot.id] } });
  for (const [id, text] of [
    ["b1", "First"],
    ["b2", "Second"],
  ] as const) {
    store.items.put({
      id,
      conversationId,
      createdAt: Date.now(),
      kind: "bot",
      botId: bot.id,
      text,
    });
  }
  delivered.length = 0;
  emit("snapshot", { working: {} });
  expect(delivered).toEqual([
    [
      "turn-end",
      {
        bot: expect.objectContaining({ id: bot.id }),
        conversation: expect.objectContaining({ id: conversationId }),
        reply: "First\n\nSecond",
      },
    ],
  ]);
});

test("a task bot is news when it becomes ready to merge, and again after going back to work", () => {
  const { bot, delivered, emit } = setup();
  const task = (status: "working" | "review"): Bot => ({
    ...bot,
    projectId: "p1",
    task: {
      description: "Add greeting",
      branch: "ngb/add-greeting",
      worktreePath: "/tmp/w",
      startCommit: "abc",
      chiefId: "chief",
      status,
      prUrl: null,
    },
  });
  emit("snapshot", { bots: [task("working")] });
  emit("snapshot", { bots: [task("review")] });
  emit("snapshot", { bots: [task("review")] });
  emit("snapshot", { bots: [task("working")] });
  emit("snapshot", { bots: [task("review")] });
  expect(delivered.map(([event]) => event)).toEqual([
    "task-ready",
    "task-ready",
  ]);
  expect(delivered[0]?.[1]).toMatchObject({
    branch: "ngb/add-greeting",
    prUrl: null,
  });
});
