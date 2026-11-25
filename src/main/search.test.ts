import { expect, test } from "bun:test";
import { addBot } from "@/bots";
import { search, snippet } from "@/search";
import { directConversationId, openStore } from "@/store";

test("search names who wrote each message, and snippets are plain text", () => {
  const store = openStore(":memory:", () => undefined);
  const mark = { color: "blue", shape: "drop" } as const;
  const { bot: chief } = addBot(store, {
    name: "Chief",
    role: "Leads repo",
    instructions: "",
    mark,
  });
  const { bot: worker } = addBot(store, {
    name: "fix-login",
    role: "Task bot",
    instructions: "",
    mark,
  });
  const chiefChat = directConversationId(chief.id);
  store.items.put({
    id: "1",
    conversationId: chiefChat,
    createdAt: 1,
    kind: "user",
    text: "Fix the login flow",
    attachments: [],
  });
  store.items.put({
    id: "2",
    conversationId: chiefChat,
    createdAt: 2,
    kind: "bot",
    botId: chief.id,
    text: "On it: **login** next",
  });
  store.items.put({
    id: "3",
    conversationId: chiefChat,
    createdAt: 3,
    kind: "bot",
    botId: worker.id,
    text: "Done with `login`",
  });

  const titles = search(store, "login").map((result) => result.title);
  expect(titles).toEqual(
    expect.arrayContaining([
      "fix-login",
      "You to Chief",
      "Chief to you",
      "fix-login in Chief",
    ])
  );
  expect(snippet("On it: **login** next", "login")).toBe("On it: login next");
});
