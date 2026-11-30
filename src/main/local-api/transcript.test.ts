import { expect, test } from "bun:test";
import { chatLines, replyFrom } from "@/local-api/transcript";
import type { Item } from "@/shared/types";

const names = new Map([["qa", "QA"]]);
let clock = 0;
const base = () => ({
  id: `i${++clock}`,
  conversationId: "dm:qa",
  createdAt: clock,
});

// Built from parts, so the fixture never looks like a real credential to a scanner.
const TOKEN = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
const withToken = `curl -H "Authorization: Bearer ${TOKEN}" https://api.github.com/user`;

test("an approval's command reaches ngb and MCP with its credentials masked", () => {
  const [line] = chatLines(
    [
      {
        ...base(),
        kind: "approval",
        botId: "qa",
        tool: "run_command",
        title: "run a command",
        detail: withToken,
        status: "pending",
      },
    ],
    names,
    "Sam"
  );
  expect(line?.text).toContain("api.github.com");
  expect(line?.text).not.toContain(TOKEN);
});

test("chat lines word each item for a terminal", () => {
  const items: Item[] = [
    {
      ...base(),
      kind: "user",
      text: "why does this fail?",
      attachments: [],
      source: "the terminal",
    },
    {
      ...base(),
      kind: "event",
      botId: "qa",
      icon: "terminal",
      text: "Ran npm test",
    },
    {
      ...base(),
      kind: "approval",
      botId: "qa",
      title: "run a command",
      detail: "npm test\n(in /code)",
      status: "pending",
    },
    {
      ...base(),
      kind: "thoughts",
      botId: "qa",
      text: "The diff looks off by one.",
      durationMs: 900,
    },
    { ...base(), kind: "bot", botId: "qa", text: "  It expected 2.  " },
    { ...base(), kind: "bot", botId: "qa", text: "", streaming: true },
    {
      ...base(),
      kind: "choice",
      botId: "qa",
      question: "Fix it?",
      options: ["Yes", "No"],
      answer: 0,
    },
    { ...base(), kind: "error", botId: "qa", text: "Rate limited" },
  ];
  expect(
    chatLines(items, names, "Sam").map(({ at: _at, ...line }) => line)
  ).toEqual([
    {
      kind: "user",
      author: "Sam",
      text: "why does this fail?",
      source: "the terminal",
    },
    { kind: "activity", author: null, text: "Ran npm test" },
    {
      kind: "activity",
      author: "QA",
      text: "asked to run a command: npm test (waiting for you)",
    },
    { kind: "bot", author: "QA", text: "It expected 2." },
    {
      kind: "bot",
      author: "QA",
      text: "Fix it?\nA) Yes  B) No\nAnswered A: Yes",
    },
    { kind: "error", author: null, text: "Rate limited" },
  ]);
});

test("a turn's reply carries its files, an open question, or its failure", () => {
  const file: Item = {
    ...base(),
    kind: "file",
    botId: "qa",
    file: { path: "/w/report.md", name: "report.md", size: 4 },
  };
  expect(replyFrom("QA", "Done.", [file])).toEqual({
    bot: "QA",
    status: "replied",
    text: "Done.",
    files: ["/w/report.md"],
  });
  const question: Item = {
    ...base(),
    kind: "choice",
    botId: "qa",
    question: "Which branch?",
    options: ["main", "beta"],
    answer: null,
  };
  expect(replyFrom("QA", "", [question])).toMatchObject({
    status: "asked",
    question: { text: "Which branch?", options: ["main", "beta"] },
  });
  const error: Item = {
    ...base(),
    kind: "error",
    botId: "qa",
    text: "Gateway down",
  };
  expect(replyFrom("QA", "Starting", [question, error])).toMatchObject({
    status: "failed",
    text: "Starting",
    error: "Gateway down",
  });
});

test("reactions ride along on their lines, and answer an ask that only got one", () => {
  const [line] = chatLines(
    [
      {
        ...base(),
        kind: "user",
        text: "thanks",
        attachments: [],
        reactions: [{ emoji: "👍", botId: "qa", at: 2 }],
      },
    ],
    names,
    "Sam"
  );
  expect(line?.reactions).toEqual([{ emoji: "👍", by: "QA" }]);
  expect(replyFrom("QA", "", [], "👍")).toEqual({
    bot: "QA",
    status: "replied",
    text: "",
    files: [],
    reaction: "👍",
  });
});
