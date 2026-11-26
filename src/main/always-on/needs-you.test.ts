import { expect, test } from "bun:test";
import { createNeedsYou } from "@/always-on/needs-you";
import type {
  ApprovalItem,
  BotItem,
  ChoiceItem,
  UserItem,
} from "@/shared/types";

let clock = 0;
const base = (conversationId: string) => ({
  id: `item-${++clock}`,
  conversationId,
  createdAt: clock,
});
const approval = (conversationId: string): ApprovalItem => ({
  ...base(conversationId),
  kind: "approval",
  botId: "bot",
  title: "run a command",
  detail: "git push",
  status: "pending",
});
const question = (conversationId: string): ChoiceItem => ({
  ...base(conversationId),
  kind: "choice",
  botId: "bot",
  question: "Tea or coffee?",
  options: ["Tea", "Coffee"],
  answer: null,
});
const said = (conversationId: string): UserItem => ({
  ...base(conversationId),
  kind: "user",
  text: "Coffee",
  attachments: [],
});
const reply = (conversationId: string): BotItem => ({
  ...base(conversationId),
  kind: "bot",
  botId: "bot",
  text: "On it",
});

const waiting = (needsYou: ReturnType<typeof createNeedsYou>) =>
  needsYou
    .chats()
    .map(({ conversationId, asks, latest }) => [
      conversationId,
      asks,
      latest.text,
    ]);

test("counts chats waiting on an approval or an unanswered question, latest first", () => {
  const needsYou = createNeedsYou();
  expect(
    needsYou.observe([
      approval("dm:a"),
      question("dm:b"),
      reply("dm:c"),
      approval("dm:a"),
    ])
  ).toBe(true);
  expect(waiting(needsYou)).toEqual([
    ["dm:a", 2, "Needs approval: run a command"],
    ["dm:b", 1, "Tea or coffee?"],
  ]);
  // Streaming replies change nothing, so the menu bar isn't rebuilt for them.
  expect(needsYou.observe([reply("dm:a")])).toBe(false);
});

test("a settled approval or an answer clears the ask", () => {
  const needsYou = createNeedsYou();
  const asked = approval("dm:a");
  const choice = question("dm:b");
  needsYou.observe([asked, choice]);
  needsYou.observe([
    { ...asked, status: "allowed" },
    { ...choice, answer: 1 },
  ]);
  expect(waiting(needsYou)).toEqual([]);
});

test("writing back moves past a question, but an approval still waits", () => {
  const needsYou = createNeedsYou();
  needsYou.observe([approval("dm:a"), question("dm:a"), question("dm:b")]);
  expect(needsYou.observe([said("dm:a")])).toBe(true);
  expect(waiting(needsYou)).toEqual([
    ["dm:b", 1, "Tea or coffee?"],
    ["dm:a", 1, "Needs approval: run a command"],
  ]);
});

test("a question asked after the human's last message still waits", () => {
  const needsYou = createNeedsYou();
  // How a chat reads back at launch: oldest first.
  needsYou.observe([said("dm:a"), question("dm:a")]);
  expect(waiting(needsYou)).toEqual([["dm:a", 1, "Tea or coffee?"]]);
});

test("removed items and chats that are gone stop counting", () => {
  const needsYou = createNeedsYou();
  const folded = question("dm:a");
  needsYou.observe([folded, approval("group:x"), approval("dm:b")]);
  needsYou.observe([], [folded.id]);
  expect(needsYou.keepOnly(new Set(["dm:b"]))).toBe(true);
  expect(waiting(needsYou)).toEqual([
    ["dm:b", 1, "Needs approval: run a command"],
  ]);
});
