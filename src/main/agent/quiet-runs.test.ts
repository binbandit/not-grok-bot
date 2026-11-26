import { describe, expect, test } from "bun:test";
import { foldQuietRun, isQuietRun, routineTrigger } from "@/agent/quiet-runs";
import type { EventIcon, EventItem, Item, Routine } from "@/shared/types";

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

/** The clock reads 3:40 PM, whatever the locale puts between the time and PM. */
const QUIET_LINE = /^Checked CI on main at 3:40\sPM, nothing new$/u;

let next = 0;
const base = () => ({
  id: `i${++next}`,
  conversationId: "dm:b1",
  createdAt: next,
});
const said = (text: string): Item => ({
  ...base(),
  kind: "bot",
  botId: "b1",
  text,
});
const did = (icon: EventIcon, text: string): EventItem => ({
  ...base(),
  kind: "event",
  botId: "b1",
  icon,
  text,
});
const human = (text: string): Item => ({
  ...base(),
  kind: "user",
  text,
  attachments: [],
});
const quietLine = (routineId: string): Item => ({
  ...did("routine", "Checked CI at 3:30 PM, nothing new"),
  quietRun: { routineId, steps: [] },
});

describe("isQuietRun", () => {
  const start = did("routine", 'Running routine "Watch CI"');
  const ran = did("terminal", "Ran gh run list --branch main");

  test("saying nothing new, or nothing at all, keeps a run quiet", () => {
    expect(
      isQuietRun({ saidNothingNew: true, items: [start, ran], aborted: false })
    ).toBe(true);
    expect(
      isQuietRun({ saidNothingNew: false, items: [start, ran], aborted: false })
    ).toBe(true);
    // A word of narration doesn't overrule the bot saying there's nothing new.
    expect(
      isQuietRun({
        saidNothingNew: true,
        items: [start, said("Checking CI."), ran],
        aborted: false,
      })
    ).toBe(true);
  });

  test("a reasoning model's thoughts fold away with the rest of a quiet run", () => {
    const thought: Item = {
      ...base(),
      kind: "thoughts",
      botId: "b1",
      text: "Main's last run passed; nothing new.",
      durationMs: 900,
    };
    const items = [start, thought, ran];
    expect(isQuietRun({ saidNothingNew: true, items, aborted: false })).toBe(
      true
    );
    const fold = foldQuietRun({
      routine,
      checked: "CI",
      items,
      startId: start.id,
      chat: items,
      at: 0,
    });
    expect(fold.remove).toContain(thought.id);
    expect(fold.line.quietRun?.steps).toEqual([
      { icon: "terminal", text: "Ran gh run list --branch main" },
    ]);
  });

  test("a message without nothing_to_report is news", () => {
    expect(
      isQuietRun({
        saidNothingNew: false,
        items: [start, ran, said("Main is red: the build job fails.")],
        aborted: false,
      })
    ).toBe(false);
  });

  test("anything that involved the human or a teammate speaks up, whatever the bot said", () => {
    const approval: Item = {
      ...base(),
      kind: "approval",
      botId: "b1",
      title: "run a command",
      detail: "gh pr review 12 --approve",
      status: "allowed",
    };
    const error: Item = { ...base(), kind: "error", botId: "b1", text: "Nope" };
    for (const item of [
      approval,
      error,
      did("message-out", "Messaged repo Chief"),
      did("spawn", "Spawned fix-ci"),
    ]) {
      expect(
        isQuietRun({
          saidNothingNew: true,
          items: [start, item],
          aborted: false,
        })
      ).toBe(false);
    }
  });

  test("a stopped run is never folded away", () => {
    expect(
      isQuietRun({ saidNothingNew: true, items: [start], aborted: true })
    ).toBe(false);
  });
});

describe("foldQuietRun", () => {
  test("the run's items give way to one line that keeps its steps", () => {
    const start = did("routine", 'Running routine "Watch CI"');
    const items = [
      start,
      did("terminal", "Ran gh run list"),
      said("All green."),
    ];
    const fold = foldQuietRun({
      routine,
      checked: "CI on main.",
      items,
      startId: start.id,
      chat: [human("hi"), ...items],
      at: new Date(2026, 10, 26, 15, 40).getTime(),
    });
    expect(fold.remove).toEqual(items.map((item) => item.id));
    expect(fold.line.text).toMatch(QUIET_LINE);
    expect(fold.line.quietRun).toEqual({
      routineId: "watch-ci",
      steps: [
        { icon: "terminal", text: "Ran gh run list" },
        { icon: "info", text: "All green." },
      ],
    });
  });

  test("the routine's last quiet line is replaced while nothing else happened since", () => {
    const earlier = quietLine("watch-ci");
    const other = quietLine("review-prs");
    const start = did("routine", 'Running routine "Watch CI"');
    const fold = foldQuietRun({
      routine,
      checked: null,
      items: [start],
      startId: start.id,
      chat: [earlier, other, start],
      at: 0,
    });
    expect(fold.remove).toEqual([earlier.id, start.id]);
    expect(fold.line.text).toStartWith('Ran "Watch CI" at ');
  });

  test("a quiet line stays once the chat has moved on", () => {
    const earlier = quietLine("watch-ci");
    const start = did("routine", 'Running routine "Watch CI"');
    const fold = foldQuietRun({
      routine,
      checked: "CI",
      items: [start],
      startId: start.id,
      chat: [earlier, human("thanks"), start],
      at: 0,
    });
    expect(fold.remove).toEqual([start.id]);
  });
});

test("a run's prompt carries its notes from last time", () => {
  expect(routineTrigger(routine, "Sam")).toContain(
    "no notes from earlier runs"
  );
  const prompt = routineTrigger({ ...routine, state: "last run: 9912" }, "Sam");
  expect(prompt).toContain("Your notes from earlier runs:\nlast run: 9912");
  expect(prompt).toContain("nothing_to_report");
  expect(prompt.endsWith("Check CI on main.")).toBe(true);
});
