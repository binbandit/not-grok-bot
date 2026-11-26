import { describe, expect, test } from "bun:test";
import type { ModelMessage } from "ai";
import { buildHistory, compactOldPages, withTrigger } from "@/agent/history";
import type { Bot, Item } from "@/shared/types";

const bot = (id: string, name: string): Bot => ({
  id,
  name,
  role: "",
  instructions: "",
  mark: { color: "green", shape: "circle" },
  connectorIds: [],
  createdAt: 0,
});
const slm = bot("slm", "SLMob");
const cos = bot("cos", "Chief of Staff");
const bots = new Map([slm, cos].map((b) => [b.id, b]));
let clock = 0;
const base = () => ({
  id: `i${++clock}`,
  conversationId: "c",
  createdAt: clock,
});

// Built from parts, so the fixture never looks like a real credential to a scanner.
const TOKEN = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
const withToken = `curl -H "Authorization: Bearer ${TOKEN}" https://api.github.com/user`;

describe("buildHistory", () => {
  test("an approval's command reaches history with its credentials masked", () => {
    const history = buildHistory(
      [
        {
          ...base(),
          kind: "approval",
          botId: "slm",
          tool: "run_command",
          title: "run a command",
          detail: withToken,
          status: "pending",
        },
      ],
      slm,
      bots,
      { userName: "Sam", group: false }
    );
    const text = JSON.stringify(history);
    expect(text).toContain("api.github.com");
    expect(text).not.toContain(TOKEN);
  });

  test("own messages are the assistant; everything else is the user side, merged into turns", () => {
    const items: Item[] = [
      { ...base(), kind: "bot", botId: "slm", text: "Hi! What first?" },
      { ...base(), kind: "user", text: "Plan my week", attachments: [] },
      {
        ...base(),
        kind: "event",
        botId: "slm",
        icon: "routine",
        text: 'New routine "Weekly meal prep"',
      },
      { ...base(), kind: "bot", botId: "slm", text: "Done." },
      {
        ...base(),
        kind: "bot",
        botId: "cos",
        text: "I'll fold it into the digest.",
      },
      { ...base(), kind: "error", botId: "slm", text: "boom" },
    ];
    expect(
      buildHistory(items, slm, bots, { userName: "Sam", group: false })
    ).toEqual([
      { role: "user", content: "(Earlier in this conversation)" },
      { role: "assistant", content: "Hi! What first?" },
      { role: "user", content: "Plan my week" },
      {
        role: "assistant",
        content: '[New routine "Weekly meal prep"]\n\nDone.',
      },
      {
        role: "user",
        content: "Chief of Staff: I'll fold it into the digest.",
      },
    ]);
  });

  test("group chats name the human and show other bots' activity", () => {
    const items: Item[] = [
      {
        ...base(),
        kind: "user",
        text: "@Chief of Staff thoughts?",
        attachments: [{ path: "uploads/a.pdf", name: "a.pdf", size: 1 }],
      },
      {
        ...base(),
        kind: "event",
        botId: "cos",
        icon: "message-out",
        text: "Messaged SLMob",
        detail: "Can you prep?",
      },
    ];
    expect(
      buildHistory(items, slm, bots, { userName: "Sam", group: true })
    ).toEqual([
      {
        role: "user",
        content:
          "Sam: @Chief of Staff thoughts?\n(Attached: uploads/a.pdf)\n\n[Chief of Staff: Messaged SLMob: Can you prep?]",
      },
    ]);
  });

  test("thoughts stay out, the bot's own and its teammates'", () => {
    const items: Item[] = [
      { ...base(), kind: "user", text: "Plan my week", attachments: [] },
      {
        ...base(),
        kind: "thoughts",
        botId: "slm",
        text: "**Planning** Meals first, then the gym.",
        durationMs: 4000,
      },
      { ...base(), kind: "bot", botId: "slm", text: "Meals first." },
      {
        ...base(),
        kind: "thoughts",
        botId: "cos",
        text: "They might want a digest.",
        durationMs: 2000,
      },
    ];
    expect(
      buildHistory(items, slm, bots, { userName: "", group: false })
    ).toEqual([
      { role: "user", content: "Plan my week" },
      { role: "assistant", content: "Meals first." },
    ]);
  });

  test("choices and their answers read naturally", () => {
    const items: Item[] = [
      {
        ...base(),
        kind: "choice",
        botId: "slm",
        question: "Which?",
        options: ["This works", "Vegetarian"],
        answer: 1,
      },
      { ...base(), kind: "user", text: "B: Vegetarian", attachments: [] },
    ];
    expect(
      buildHistory(items, slm, bots, { userName: "", group: false }).slice(1)
    ).toEqual([
      {
        role: "assistant",
        content: "[Asked: Which? (options: A) This works B) Vegetarian)]",
      },
      { role: "user", content: "B: Vegetarian" },
    ]);
  });
});

test("withTrigger appends to the last user turn or adds one", () => {
  expect(withTrigger([{ role: "user", content: "hi" }], "[Routine]")).toEqual([
    { role: "user", content: "hi\n\n[Routine]" },
  ]);
  expect(
    withTrigger([{ role: "assistant", content: "ok" }], "[Routine]")
  ).toEqual([
    { role: "assistant", content: "ok" },
    { role: "user", content: "[Routine]" },
  ]);
});

describe("compactOldPages", () => {
  const page = (id: string): ModelMessage => ({
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: id,
        toolName: "browser_open",
        output: { type: "text", value: `page ${id}` },
      },
    ],
  });

  test("keeps the two newest page snapshots and stubs older ones", () => {
    const compacted = compactOldPages([
      page("1"),
      page("2"),
      { role: "user", content: "x" },
      page("3"),
    ]);
    const outputs = compacted?.flatMap((message) =>
      message.role === "tool"
        ? message.content.map((part) =>
            part.type === "tool-result" ? part.output : null
          )
        : []
    );
    expect(outputs).toEqual([
      {
        type: "text",
        value:
          "[Older page snapshot removed. Take a new snapshot if you need it.]",
      },
      { type: "text", value: "page 2" },
      { type: "text", value: "page 3" },
    ]);
  });

  test("does nothing while there are few snapshots", () => {
    expect(compactOldPages([page("1"), page("2")])).toBeUndefined();
  });
});
