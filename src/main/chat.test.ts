import { expect, test } from "bun:test";
import type { NewItem } from "@/chat";
import { createChat } from "@/chat";
import { openStore } from "@/store";

const CHAT = "dm:scout";

/** A chat with one bot, looked at by nobody, that counts its notifications. */
function setUp() {
  const store = openStore(":memory:", () => undefined);
  store.bots.put({
    id: "scout",
    name: "Deal Scout",
    role: "Tracks prices",
    instructions: "",
    mark: { color: "amber", shape: "hexagon" },
    connectorIds: [],
    createdAt: 0,
  });
  store.conversations.put({
    id: CHAT,
    kind: "direct",
    name: null,
    botIds: ["scout"],
    pinned: false,
    unread: false,
    preview: "",
    updatedAt: 0,
  });
  const notified: string[] = [];
  const chat = createChat(store, {
    isViewing: () => false,
    notify: (_conversationId, _title, body) => notified.push(body),
  });
  const conversation = () => store.conversations.get(CHAT);
  return { chat, notified, conversation };
}

const said = (text: string): NewItem => ({
  kind: "bot",
  conversationId: CHAT,
  botId: "scout",
  text,
});
const question: NewItem = {
  kind: "choice",
  conversationId: CHAT,
  botId: "scout",
  question: "Which one?",
  options: ["The cheap one", "The good one"],
  answer: null,
};

test("a held message speaks up once, when its run lets it through", () => {
  const { chat, notified, conversation } = setUp();
  const hold = chat.hold(CHAT, "scout");
  chat.post(said("Prices dropped."));
  expect(notified).toEqual([]);
  expect(conversation()?.unread).toBe(false);
  hold.release(true);
  expect(notified).toEqual(["Prices dropped."]);
  expect(conversation()).toMatchObject({
    unread: true,
    preview: "Prices dropped.",
  });
});

test("a question that already reached the human isn't delivered again", () => {
  const { chat, notified, conversation } = setUp();
  const hold = chat.hold(CHAT, "scout");
  chat.post(said("Two deals came up."));
  chat.post(question);
  expect(notified).toEqual(["Which one?"]);
  // The run keeps everything it posted, the question included.
  expect(hold.ids()).toHaveLength(2);
  hold.release(true);
  expect(notified).toEqual(["Which one?"]);
  expect(conversation()?.preview).toBe("Which one?");
});

test("what's held after a question still speaks up", () => {
  const { chat, notified } = setUp();
  const hold = chat.hold(CHAT, "scout");
  chat.post(question);
  chat.post(said("Never mind, I picked the good one."));
  hold.release(true);
  expect(notified).toEqual([
    "Which one?",
    "Never mind, I picked the good one.",
  ]);
});
