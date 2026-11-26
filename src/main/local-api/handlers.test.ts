import { expect, test } from "bun:test";
import { createAsked } from "@/local-api/handlers";
import type { Item } from "@/shared/types";

const base = { id: "i", conversationId: "dm:qa", createdAt: 0 };
const reply: Item = { ...base, kind: "bot", botId: "qa", text: "Done." };
const approval: Item = {
  ...base,
  kind: "approval",
  botId: "qa",
  title: "run a command",
  detail: "npm test",
  status: "pending",
};

test("a reply someone is waiting on stays quiet; what needs the human doesn't", () => {
  const asked = createAsked();
  expect(asked.isAwaited(reply)).toBe(false);
  const first = asked.hold("dm:qa");
  const second = asked.hold("dm:qa");
  expect(asked.isAwaited(reply)).toBe(true);
  expect(asked.isAwaited(approval)).toBe(false);
  expect(asked.isAwaited({ ...reply, conversationId: "dm:other" })).toBe(false);
  first();
  expect(asked.isAwaited(reply)).toBe(true);
  second();
  expect(asked.isAwaited(reply)).toBe(false);
});
