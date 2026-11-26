import { expect, test } from "bun:test";
import type { TeamState } from "@/always-on/tray-menu";
import {
  MENU_CHATS,
  teamSummary,
  trayGlyph,
  trayMenu,
  trayTitle,
} from "@/always-on/tray-menu";

const quiet: TeamState = { working: 0, paused: false, waiting: [] };
const chat = (n: number) => ({
  conversationId: `dm:${n}`,
  title: `Bot ${n}`,
  text: "Needs approval: run a command",
});

/** The menu as its labels, the way someone reads it. */
const labels = (state: TeamState) =>
  trayMenu(state).map((item) =>
    item.type === "separator" ? "---" : item.label
  );

test("says how many bots work and how many chats need the human", () => {
  expect(teamSummary(quiet)).toBe("All quiet");
  expect(teamSummary({ ...quiet, working: 1 })).toBe("1 bot working");
  expect(teamSummary({ ...quiet, working: 3, waiting: [chat(1)] })).toBe(
    "3 bots working · 1 chat needs you"
  );
  expect(teamSummary({ ...quiet, waiting: [chat(1), chat(2)] })).toBe(
    "2 chats need you"
  );
  expect(teamSummary({ ...quiet, paused: true })).toBe("Paused");
  expect(teamSummary({ ...quiet, paused: true, working: 2 })).toBe(
    "Paused · 2 bots finishing up"
  );
});

test("the glyph and the count beside it", () => {
  expect(trayGlyph(quiet)).toBe("idle");
  expect(trayGlyph({ ...quiet, working: 1 })).toBe("working");
  expect(trayGlyph({ ...quiet, working: 1, paused: true })).toBe("paused");
  expect(trayTitle(quiet)).toBe("");
  expect(trayTitle({ ...quiet, waiting: [chat(1), chat(2)] })).toBe("2");
});

test("a quiet team's menu: open, pause, quit", () => {
  expect(labels(quiet)).toEqual([
    "All quiet",
    "Open Not Grok Bot",
    "---",
    "Pause All Bots",
    "---",
    "Quit Not Grok Bot",
  ]);
  expect(labels({ ...quiet, paused: true })).toContain("Resume All Bots");
});

test("lists the chats that need the human, each opening its chat", () => {
  const menu = trayMenu({
    ...quiet,
    waiting: [
      {
        conversationId: "dm:qa",
        title: "QA",
        text: "Which branch should I test?\nmain or the release branch, or something else entirely",
      },
    ],
  });
  expect(menu.slice(2, 5)).toEqual([
    { type: "separator" },
    { type: "header", label: "Needs You" },
    {
      type: "action",
      label: "QA",
      sublabel: "Which branch should I test? main or the release branch, or…",
      action: { kind: "open", conversationId: "dm:qa" },
    },
  ]);
});

test("a long list stops short, with the rest a click away", () => {
  const waiting = Array.from({ length: MENU_CHATS + 3 }, (_, n) => chat(n));
  const menu = labels({ ...quiet, waiting });
  expect(menu.filter((label) => label.startsWith("Bot "))).toHaveLength(
    MENU_CHATS
  );
  expect(menu).toContain("3 More Chats…");
});
