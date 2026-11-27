import { expect, test } from "bun:test";
import { openStore } from "@/store";

test("thoughts don't use up the window of items a bot's history is built from", () => {
  const store = openStore(":memory:", () => undefined);
  const base = { conversationId: "c", botId: "ada" };
  store.items.put({
    ...base,
    id: "ask",
    createdAt: 1,
    kind: "user",
    text: "Plan my week",
    attachments: [],
  });
  for (const at of [2, 4]) {
    store.items.put({
      ...base,
      id: `thoughts-${at}`,
      createdAt: at,
      kind: "thoughts",
      text: "Meals first.",
      durationMs: 1000,
    });
  }
  store.items.put({
    ...base,
    id: "reply",
    createdAt: 3,
    kind: "bot",
    text: "Meals first, then the gym.",
  });
  expect(store.items.history("c", 2).map((item) => item.id)).toEqual([
    "ask",
    "reply",
  ]);
  expect(store.items.recent("c", 2).map((item) => item.id)).toEqual([
    "reply",
    "thoughts-4",
  ]);
});

test("deleting a chat's items says which ones went, so a window showing it empties too", () => {
  const events: unknown[] = [];
  const store = openStore(":memory:", (event, payload) => {
    if (event === "items") {
      events.push(payload);
    }
  });
  for (const id of ["one", "two"]) {
    store.items.put({
      id,
      conversationId: "c",
      createdAt: 1,
      kind: "user",
      text: id,
      attachments: [],
    });
  }
  events.length = 0;
  store.items.deleteConversation("c");
  expect(store.items.list("c")).toEqual([]);
  expect(events).toEqual([
    { conversationId: "c", upserts: [], removed: ["one", "two"] },
  ]);
  // An empty chat has nothing to say.
  store.items.deleteConversation("c");
  expect(events).toHaveLength(1);
});
