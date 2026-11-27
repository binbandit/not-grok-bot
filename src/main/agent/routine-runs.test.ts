import { beforeEach, expect, test } from "bun:test";
import type { ToolExecutionOptions } from "ai";
import { createRoutineTools, startRoutineRun } from "@/agent/routine-runs";
import { createChat } from "@/chat";
import type { Routine } from "@/shared/types";
import type { Store } from "@/store";
import { openStore } from "@/store";

const routine: Routine = {
  id: "watch-ci",
  botId: "b1",
  name: "Watch CI",
  instructions: "Check CI on main.",
  cron: "*/10 * * * *",
  enabled: true,
  lastRunAt: null,
  createdAt: 0,
};
const conversationId = "dm:b1";
const options: ToolExecutionOptions<unknown> = {
  toolCallId: "call",
  messages: [],
  context: undefined,
};

let store: Store;
let notified: string[];
let chat: ReturnType<typeof createChat>;

beforeEach(() => {
  store = openStore(":memory:", () => undefined);
  notified = [];
  chat = createChat(store, {
    isViewing: () => false,
    notify: (_id, _title, body) => notified.push(body),
  });
  store.bots.put({
    id: "b1",
    name: "CI Watcher",
    role: "Watches CI",
    instructions: "",
    mark: { color: "blue", shape: "circle" },
    connectorIds: [],
    createdAt: 0,
  });
  store.conversations.put({
    id: conversationId,
    kind: "direct",
    name: null,
    botIds: ["b1"],
    pinned: false,
    unread: false,
    preview: "Watches CI",
    updatedAt: 0,
  });
  store.routines.put(routine);
});

const conversation = () => store.conversations.get(conversationId);
const say = (text: string) =>
  chat.post({ kind: "bot", conversationId, botId: "b1", text });

test("a quiet run leaves one line, no unread and no notification", async () => {
  const check = startRoutineRun({ store, chat }, routine);
  say("Checking CI.");
  const tools = createRoutineTools({ store }, check.run);
  await tools.nothing_to_report?.execute?.({ checked: "CI on main" }, options);
  check.finish(false);

  const items = store.items.list(conversationId);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    kind: "event",
    quietRun: { routineId: "watch-ci" },
  });
  expect(conversation()).toMatchObject({
    unread: false,
    preview: "Watches CI",
  });
  expect(notified).toEqual([]);
});

test("a run with news marks the chat unread and notifies once it's done", () => {
  const check = startRoutineRun({ store, chat }, routine);
  say("Main is red: the build job fails at Run tests.");
  expect(notified).toEqual([]);
  check.finish(false);

  expect(store.items.list(conversationId)).toHaveLength(2);
  expect(conversation()).toMatchObject({
    unread: true,
    preview: "Main is red: the build job fails at Run tests.",
  });
  expect(notified).toEqual(["Main is red: the build job fails at Run tests."]);
});

test("an approval during a run reaches the human right away", () => {
  startRoutineRun({ store, chat }, routine);
  chat.post({
    kind: "approval",
    conversationId,
    botId: "b1",
    title: "run a command",
    detail: "bun outdated",
    status: "pending",
  });
  expect(conversation()?.unread).toBe(true);
  expect(notified).toEqual(["Needs approval: run a command"]);
});

test("routine state is saved for the next run, within its limit", async () => {
  const tools = createRoutineTools({ store }, { routine, nothingNew: null });
  const save = (state: string) =>
    tools.save_routine_state?.execute?.({ state }, options);
  expect(await save("last main run: 9912")).toBe("Saved for next time.");
  expect(store.routines.get("watch-ci")?.state).toBe("last main run: 9912");
  expect(await save("x".repeat(2001))).toContain("keep it under 2000");
  expect(store.routines.get("watch-ci")?.state).toBe("last main run: 9912");
  store.routines.delete("watch-ci");
  expect(await save("anything")).toContain("deleted");
});

test("routine tools exist only during a routine run", () => {
  expect(createRoutineTools({ store }, undefined)).toEqual({});
});

test("a watched routine's run that got through has seen what woke it; a failed or stopped one hasn't", () => {
  const woken = { ...routine, watched: { at: 1, seen: "A", waking: "B" } };
  store.routines.put(woken);
  const failed = startRoutineRun({ store, chat }, woken);
  chat.post({
    kind: "error",
    conversationId,
    botId: "b1",
    text: "The AI gateway is rate limiting requests",
  });
  failed.finish(false);
  startRoutineRun({ store, chat }, woken).finish(true);
  expect(store.routines.get("watch-ci")?.watched).toEqual(woken.watched);

  const done = startRoutineRun({ store, chat }, woken);
  say("Main is red: the build job fails at Run tests.");
  done.finish(false);
  expect(store.routines.get("watch-ci")?.watched).toEqual({ at: 1, seen: "B" });
});
