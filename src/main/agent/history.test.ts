import { describe, expect, test } from "bun:test";
import type { ModelMessage } from "ai";
import {
  asMessages,
  compactOldPages,
  historyLines,
  producedSince,
} from "@/agent/history";
import { continueThread, noteLine } from "@/agent/threads";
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

describe("historyLines", () => {
  test("an approval's command reaches history with its credentials masked", () => {
    const history = historyLines(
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

  test("own messages are the assistant; everything else is the user side, merged into turns with the note last", () => {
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
      asMessages(
        historyLines(items, slm, bots, { userName: "Sam", group: false }),
        "[Now: Monday]"
      )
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
        content:
          "Chief of Staff: I'll fold it into the digest.\n\n[Now: Monday]",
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
      historyLines(items, slm, bots, { userName: "Sam", group: true }).map(
        (line) => line.text
      )
    ).toEqual([
      "Sam: @Chief of Staff thoughts?\n(Attached: uploads/a.pdf)",
      "[Chief of Staff: Messaged SLMob: Can you prep?]",
    ]);
  });

  test("a report reads once, says who sent it after they retire, and long details stay short", () => {
    const items: Item[] = [
      {
        ...base(),
        kind: "event",
        botId: "gone",
        icon: "message-in",
        text: "Message from fix-login",
        targetBotId: "gone",
      },
      { ...base(), kind: "bot", botId: "gone", text: "Fixed the redirect." },
      {
        ...base(),
        kind: "event",
        botId: "cos",
        icon: "memory",
        text: "Updated the repo notes",
        detail: "x".repeat(5000),
      },
    ];
    const names = {
      get: (id: string) =>
        bots.get(id) ?? (id === "gone" ? { name: "fix-login" } : undefined),
    };
    const [report, notes, ...rest] = historyLines(items, slm, names, {
      userName: "",
      group: false,
    }).map((line) => line.text);
    expect(report).toBe("fix-login: Fixed the redirect.");
    expect(notes?.length).toBeLessThan(900);
    expect(notes).toEndWith("…]");
    expect(rest).toEqual([]);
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
    const lines = historyLines(items, slm, bots, {
      userName: "",
      group: false,
    });
    expect(lines.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: "user", text: "Plan my week" },
      { role: "assistant", text: "Meals first." },
    ]);
    // Each line is its item's, so a later turn can tell which it has seen.
    expect(lines.map((line) => line.id)).toEqual(
      items.filter((_, i) => i === 0 || i === 2).map((each) => each.id)
    );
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
      historyLines(items, slm, bots, { userName: "", group: false }).map(
        ({ role, text }) => ({ role, text })
      )
    ).toEqual([
      {
        role: "assistant",
        text: "[Asked: Which? (options: A) This works B) Vegetarian)]",
      },
      { role: "user", text: "B: Vegetarian" },
    ]);
  });
});

describe("reactions", () => {
  const reading = { userName: "Sam", group: false };
  const roles = (items: Item[], self = slm) =>
    historyLines(items, self, bots, reading).map(({ role, text }) => ({
      role,
      text,
    }));

  test("each is a line of its own where it happened, worded for whoever reads it", () => {
    const reply = {
      ...base(),
      kind: "bot" as const,
      botId: "slm",
      text: "Booked the **10am** table for two.",
    };
    const thanks = {
      ...base(),
      kind: "user" as const,
      text: "thanks",
      attachments: [],
    };
    const later = {
      ...base(),
      kind: "user" as const,
      text: "And Friday?",
      attachments: [],
    };
    const items: Item[] = [
      { ...reply, reactions: [{ emoji: "❤️", at: later.createdAt }] },
      {
        ...thanks,
        reactions: [{ emoji: "👍", botId: "slm", at: thanks.createdAt }],
      },
      later,
    ];
    expect(roles(items)).toEqual([
      { role: "assistant", text: "Booked the **10am** table for two." },
      { role: "user", text: "thanks" },
      { role: "assistant", text: '[Reacted 👍 to "thanks"]' },
      { role: "user", text: "And Friday?" },
      // After the message it reacted to was answered: it goes where it happened.
      {
        role: "user",
        text: '[Sam reacted ❤️ to your message "Booked the 10am table for two."]',
      },
    ]);
    // A teammate reads the same reactions as someone else's.
    expect(roles(items, cos).slice(2)).toEqual([
      { role: "user", text: '[SLMob reacted 👍 to "thanks"]' },
      { role: "user", text: "And Friday?" },
      {
        role: "user",
        text: '[Sam reacted ❤️ to "Booked the 10am table for two."]',
      },
    ]);
  });

  test("one on a message the bot was already shown carries its thread on, so the prompt starts the same", () => {
    const reply: Item = { ...base(), kind: "bot", botId: "slm", text: "Done." };
    const shown = historyLines([reply], slm, bots, reading);
    const thread = {
      anchor: reply.id,
      lines: [...shown, noteLine(1, "[Now: Monday]")],
      produced: [],
      by: { provider: "gateway" as const, model: "m" },
    };
    const reacted: Item = {
      ...reply,
      reactions: [{ emoji: "👍", at: reply.createdAt + 5 }],
    };
    const carried = continueThread(
      thread,
      historyLines([reacted], slm, bots, reading)
    );
    expect(carried?.lines.slice(0, 2)).toEqual(thread.lines);
    expect(carried?.since.map((line) => line.text)).toEqual([
      '[Sam reacted 👍 to your message "Done."]',
    ]);
  });

  test("what a bot produced in a turn includes its reactions, and no one else's", () => {
    const start = clock + 1;
    const thanks: Item = {
      ...base(),
      kind: "user",
      text: "thanks",
      attachments: [],
      reactions: [
        { emoji: "👍", botId: "slm", at: start + 1 },
        { emoji: "😂", botId: "cos", at: start + 1 },
      ],
    };
    const earlier: Item = {
      ...base(),
      kind: "user",
      text: "older",
      attachments: [],
      reactions: [{ emoji: "❤️", botId: "slm", at: start - 10 }],
    };
    expect(producedSince([earlier, thanks], slm, bots, reading, start)).toEqual(
      [`reaction:${thanks.id}:slm`]
    );
  });
});

test("the note closes the last user turn, or is one of its own", () => {
  const line = (id: string, role: "user" | "assistant", text: string) => ({
    id,
    role,
    text,
  });
  expect(asMessages([line("a", "user", "hi")], "[Routine]")).toEqual([
    { role: "user", content: "hi\n\n[Routine]" },
  ]);
  expect(
    asMessages(
      [line("a", "user", "hi"), line("b", "assistant", "ok")],
      "[Routine]"
    )
  ).toEqual([
    { role: "user", content: "hi" },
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
