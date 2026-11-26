import { expect, test } from "bun:test";
import {
  countTasks,
  describeCounts,
  loosens,
  maxTaskBotsOf,
  mergeDecision,
  stageLabel,
  taskStage,
  taskTitle,
} from "@/shared/policy";
import type { BotTask } from "@/shared/types";

test("work the chief approves merges only as far as the human's policy goes", () => {
  expect(mergeDecision({}, "low", null)).toEqual({
    action: "hold",
    reason: "policy",
  });
  expect(mergeDecision({ mergePolicy: "approved" }, "medium", null)).toEqual({
    action: "merge",
  });
  // "Checks pass" waits for them, then merges or holds.
  const checks = { mergePolicy: "checks" } as const;
  expect(mergeDecision(checks, "low", null)).toEqual({ action: "check" });
  expect(mergeDecision(checks, "low", "pending")).toEqual({ action: "check" });
  expect(mergeDecision(checks, "low", "pass")).toEqual({ action: "merge" });
  expect(mergeDecision(checks, "low", "fail")).toEqual({
    action: "hold",
    reason: "checks",
  });
});

test("high-risk work always waits for the human, and low-risk-only holds medium too", () => {
  for (const mergePolicy of ["checks", "approved"] as const) {
    expect(mergeDecision({ mergePolicy }, "high", "pass")).toEqual({
      action: "hold",
      reason: "risk",
    });
    expect(
      mergeDecision({ mergePolicy, lowRiskOnly: true }, "medium", "pass")
    ).toEqual({ action: "hold", reason: "risk" });
    expect(
      mergeDecision({ mergePolicy, lowRiskOnly: true }, "low", "pass")
    ).toEqual({ action: "merge" });
  }
});

test("a policy change loosens when the team may do more without asking", () => {
  expect(loosens({}, { mergePolicy: "checks" })).toBe(true);
  expect(loosens({ mergePolicy: "checks" }, { mergePolicy: "approved" })).toBe(
    true
  );
  expect(
    loosens({ commandPolicy: "routine" }, { commandPolicy: "allow" })
  ).toBe(true);
  expect(
    loosens(
      { mergePolicy: "approved", lowRiskOnly: true },
      { lowRiskOnly: false }
    )
  ).toBe(true);
  // Tightening, the queue size and the standup never need an OK.
  expect(loosens({ mergePolicy: "approved" }, { mergePolicy: "human" })).toBe(
    false
  );
  expect(
    loosens({ commandPolicy: "allow" }, { commandPolicy: "routine" })
  ).toBe(false);
  expect(
    loosens({}, { lowRiskOnly: true, maxTaskBots: 12, standup: false })
  ).toBe(false);
});

test("the task bot limit defaults to four and stays in range", () => {
  expect(maxTaskBotsOf({})).toBe(4);
  expect(maxTaskBotsOf({ maxTaskBots: 2 })).toBe(2);
  expect(maxTaskBotsOf({ maxTaskBots: 0 })).toBe(1);
  expect(maxTaskBotsOf({ maxTaskBots: 99 })).toBe(12);
});

const task = (
  patch: Partial<BotTask>
): Pick<BotTask, "status" | "review" | "autoMerge" | "prUrl"> => ({
  status: "working",
  prUrl: null,
  ...patch,
});
const review = { risk: "low", reason: "Docs only", at: 1 } as const;

test("finished work is ready for the human, or in the chief's review first under auto-merge", () => {
  const done = task({ status: "review" });
  expect(taskStage(done, { mergePolicy: "human" })).toBe("ready");
  expect(stageLabel(done, undefined)).toBe("Ready to merge");
  expect(stageLabel({ ...done, prUrl: "https://x/pull/1" }, undefined)).toBe(
    "PR open"
  );
  expect(taskStage(done, { mergePolicy: "approved" })).toBe("reviewing");
  expect(taskStage({ ...done, review }, { mergePolicy: "approved" })).toBe(
    "ready"
  );
  expect(
    stageLabel(
      { ...done, review, autoMerge: "checks" },
      { mergePolicy: "checks" }
    )
  ).toBe("Checks running");
  expect(stageLabel(task({ status: "blocked" }), undefined)).toBe("Blocked");
});

test("a project's tasks sum up as working, ready, blocked and queued", () => {
  const counts = countTasks(
    [
      task({}),
      task({}),
      task({ status: "review" }),
      task({ status: "review", review, autoMerge: "merging" }),
      task({ status: "blocked" }),
    ],
    {
      mergePolicy: "human",
      queue: [
        { id: "a", title: "A", description: "A", queuedAt: 1 },
        { id: "b", title: "B", description: "B", queuedAt: 1 },
      ],
    }
  );
  expect(counts).toEqual({ working: 3, ready: 1, blocked: 1, queued: 2 });
  expect(describeCounts(counts)).toBe(
    "3 working · 1 ready · 1 blocked · 2 queued"
  );
  expect(describeCounts({ working: 0, ready: 2, blocked: 0, queued: 0 })).toBe(
    "2 ready"
  );
});

test("a task's title is its own, or the first line of its description", () => {
  expect(taskTitle({ title: "Fix login", description: "Long" })).toBe(
    "Fix login"
  );
  expect(taskTitle({ description: "Add tests\nfor the parser" })).toBe(
    "Add tests"
  );
  expect(taskTitle({ description: "x".repeat(200) })).toHaveLength(90);
});

test("a task's title never shows an em dash or an empty part", () => {
  // From the soak: an issue title the digest printed with an em dash and nothing after it.
  expect(taskTitle({ title: "Add slugify \u2014", description: "" })).toBe(
    "Add slugify"
  );
  expect(
    taskTitle({
      title: "Add slugify \u2014 \u2014 handle unicode",
      description: "",
    })
  ).toBe("Add slugify - handle unicode");
  expect(taskTitle({ title: "\u2014 Add clamp \u2013", description: "" })).toBe(
    "Add clamp"
  );
  expect(taskTitle({ title: "\u2014", description: "Write docs" })).toBe(
    "Write docs"
  );
  // Hyphens inside words are the title's own.
  expect(taskTitle({ title: "Add kebab-case", description: "" })).toBe(
    "Add kebab-case"
  );
});
