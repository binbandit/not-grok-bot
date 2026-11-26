import { expect, test } from "bun:test";
import {
  autoMergeDecision,
  countTasks,
  describeCounts,
  isActive,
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
): Pick<BotTask, "status" | "review" | "autoMerge" | "prUrl" | "resume"> => ({
  status: "working",
  prUrl: null,
  ...patch,
});
const review = { risk: "low", reason: "Docs only", at: 1, sha: "a1" } as const;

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

test("work sent back while every slot is taken waits as queued, and doesn't count as working", () => {
  const waiting = task({ resume: { trigger: "Fix it", at: 1 } });
  expect(taskStage(waiting, undefined)).toBe("queued");
  expect(stageLabel(waiting, undefined)).toBe("Queued");
  expect(isActive(waiting)).toBe(false);
  expect(isActive(task({}))).toBe(true);
  expect(isActive(task({ status: "review" }))).toBe(false);
  expect(countTasks([task({}), waiting], { queue: [] })).toEqual({
    working: 1,
    ready: 0,
    blocked: 0,
    queued: 1,
  });
});

test("approved work merges only at the commit the chief reviewed, under the policy as it is now", () => {
  const approved = { status: "review", review } as const;
  const auto = { mergePolicy: "approved" } as const;
  expect(autoMergeDecision(auto, approved, "a1", null)).toEqual({
    action: "merge",
  });
  // A push since the approval: what's there now was never reviewed.
  expect(autoMergeDecision(auto, approved, "b2", null)).toEqual({
    action: "hold",
    reason: "changed",
  });
  // Git or gh couldn't say where the branch is: never merge blind.
  expect(autoMergeDecision(auto, approved, null, null)).toEqual({
    action: "hold",
    reason: "changed",
  });
  // An approval from before reviews named their commit binds to nothing.
  const { sha: _, ...unbound } = review;
  expect(
    autoMergeDecision(
      auto,
      { status: "review", review: unbound as typeof review },
      "a1",
      null
    )
  ).toEqual({ action: "hold", reason: "changed" });
  // Not approved, or not done: nothing to merge.
  expect(autoMergeDecision(auto, { status: "review" }, "a1", null)).toEqual({
    action: "hold",
    reason: "unreviewed",
  });
  expect(
    autoMergeDecision(auto, { status: "working", review }, "a1", null)
  ).toEqual({ action: "hold", reason: "unreviewed" });
  // Tightened since the approval: the policy as it is now decides.
  expect(
    autoMergeDecision({ mergePolicy: "human" }, approved, "a1", "pass")
  ).toEqual({ action: "hold", reason: "policy" });
  expect(
    autoMergeDecision(
      { mergePolicy: "checks", lowRiskOnly: true },
      { status: "review", review: { ...review, risk: "medium" } },
      "a1",
      "pass"
    )
  ).toEqual({ action: "hold", reason: "risk" });
  expect(
    autoMergeDecision({ mergePolicy: "checks" }, approved, "a1", "pending")
  ).toEqual({ action: "check" });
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
