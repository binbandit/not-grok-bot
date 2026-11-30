import { expect, test } from "bun:test";
import type { BotInfo } from "@/shared/local-api";
import {
  formatBots,
  formatChat,
  formatReply,
  formatStatus,
  PLAIN,
} from "./format";

/** Times read "10:02 AM" or "10:02" depending on the locale. */
const CHAT_TEXT =
  /^Sam · from the terminal · 10:02(?:\s?AM)?\nwhy\?\n\n10:05(?:\s?AM)? {2}Ran npm test\n\nQA is working…$/u;

const info = (name: string, extra: Partial<BotInfo> = {}): BotInfo => ({
  id: name,
  name,
  role: "Writes code",
  kind: "bot",
  project: null,
  working: false,
  ...extra,
});

test("bots line up, with each chief's task bots under it", () => {
  const text = formatBots(
    {
      bots: [
        info("web Chief", { kind: "chief", project: "web", role: "Leads web" }),
        info("Builder", { working: true }),
        info("fix-login", { kind: "task", project: "web", working: true }),
      ],
      projects: [
        {
          name: "web",
          repoPath: "/code/web",
          chief: "web Chief",
          taskBots: ["fix-login"],
        },
      ],
    },
    PLAIN
  );
  expect(text).toBe(
    [
      "web Chief    Leads web",
      "  fix-login  Task bot in web  working",
      "Builder      Writes code      working",
      "",
      "web: /code/web, led by web Chief",
    ].join("\n")
  );
});

test("status puts what's waiting on the human after who's working", () => {
  expect(
    formatStatus(
      {
        working: [
          { bot: "QA", where: null },
          { bot: "Writer", where: "Launch" },
        ],
        waiting: [{ bot: "QA", text: "wants to run a command: npm test" }],
        idle: ["Builder"],
      },
      PLAIN
    )
  ).toBe(
    [
      "QA      working",
      "Writer  working in Launch",
      "",
      "Waiting on you",
      "  QA wants to run a command: npm test",
      "",
      "1 other bot idle",
    ].join("\n")
  );
  expect(formatStatus({ working: [], waiting: [], idle: ["QA"] }, PLAIN)).toBe(
    "Nobody is working right now."
  );
});

test("chat shows who said what, and where a message came from", () => {
  const now = Date.parse("2026-11-26T10:05:00");
  const text = formatChat(
    {
      bot: info("QA", { working: true }),
      lines: [
        {
          at: Date.parse("2026-11-26T10:02:00"),
          kind: "user",
          author: "Sam",
          text: "why?",
          source: "the terminal",
        },
        { at: now, kind: "activity", author: null, text: "Ran npm test" },
      ],
    },
    PLAIN,
    now
  );
  expect(text).toMatch(CHAT_TEXT);
});

const hint = { chat: "ngb chat QA", answer: 'ngb tell QA "B"' };

test("a reply reads as what the bot said, plus files and questions", () => {
  expect(
    formatReply(
      {
        bot: "QA",
        status: "asked",
        text: "Two options.",
        files: ["/w/plan.md"],
        question: { text: "Which?", options: ["Tea", "Coffee"] },
      },
      hint
    )
  ).toEqual({
    ok: true,
    text: 'Two options.\n\nSent /w/plan.md\n\nQA asks: Which?\nA) Tea\nB) Coffee\nAnswer in Not Grok Bot, or ngb tell QA "B".',
  });
});

test("a reply that didn't happen says why", () => {
  const base = { bot: "QA", text: "", files: [] };
  expect(formatReply({ ...base, status: "timeout" }, hint)).toEqual({
    ok: false,
    text: "QA is still working on it. The reply will be in its chat: ngb chat QA.",
  });
  expect(
    formatReply({ ...base, status: "failed", error: "Gateway down" }, hint)
  ).toEqual({ ok: false, text: "QA's turn failed: Gateway down" });
  expect(formatReply({ ...base, status: "replied" }, hint)).toEqual({
    ok: true,
    text: "QA finished without saying anything.",
  });
});

test("reactions hang under their message, and can be a whole reply", () => {
  const now = Date.parse("2026-11-26T10:05:00");
  expect(
    formatChat(
      {
        bot: info("QA"),
        lines: [
          {
            at: now,
            kind: "user",
            author: "Sam",
            text: "thanks",
            reactions: [
              { emoji: "👍", by: "QA" },
              { emoji: "❤️", by: "Ada" },
            ],
          },
        ],
      },
      PLAIN,
      now
    )
  ).toEndWith("\nthanks\n👍 QA  ❤️ Ada");
  expect(
    formatReply(
      { bot: "QA", status: "replied", text: "", files: [], reaction: "👍" },
      hint
    )
  ).toEqual({ ok: true, text: "QA reacted 👍 to your message." });
});
