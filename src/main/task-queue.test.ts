import { expect, test } from "bun:test";
import type { QueuedTask } from "@/shared/types";
import {
  findQueued,
  planSlots,
  RETRY_START_MS,
  takeStartable,
} from "@/task-queue";

const queue = ["a", "b", "c", "d", "e"];

test("only as many tasks start as the limit has free slots, first in first", () => {
  expect(takeStartable(queue, 2, 0)).toEqual({
    start: ["a", "b"],
    waiting: ["c", "d", "e"],
  });
  // One finished: the next one in line starts.
  expect(takeStartable(["c", "d", "e"], 2, 1)).toEqual({
    start: ["c"],
    waiting: ["d", "e"],
  });
  expect(takeStartable(["d"], 4, 0)).toEqual({ start: ["d"], waiting: [] });
});

test("nothing starts while every slot is busy, even when work sent back runs over the limit", () => {
  expect(takeStartable(queue, 2, 2)).toEqual({ start: [], waiting: queue });
  expect(takeStartable(queue, 2, 3)).toEqual({ start: [], waiting: queue });
});

test("a queued task is found by its id, its title, or part of it", () => {
  const tasks = [
    { id: "1", title: "Fix the login redirect" },
    { id: "2", title: "Write docs" },
  ];
  expect(findQueued(tasks, "2")?.title).toBe("Write docs");
  expect(findQueued(tasks, "write docs")?.id).toBe("2");
  expect(findQueued(tasks, "login")?.id).toBe("1");
  expect(findQueued(tasks, "deploy")).toBeUndefined();
  expect(findQueued(tasks, "  ")).toBeUndefined();
});

const queued = (
  id: string,
  patch: Pick<QueuedTask, "starting" | "failed"> = {}
): Pick<QueuedTask, "id" | "starting" | "failed"> => ({ id, ...patch });
const sentBack = (id: string, at: number) => ({ id, resume: { at } });

test("free slots go to work sent back for fixes first, oldest first, then to queued tasks", () => {
  expect(
    planSlots({
      limit: 4,
      active: 1,
      resuming: [sentBack("late", 9), sentBack("early", 2)],
      queue: [queued("a"), queued("b"), queued("c")],
      now: 100,
    })
  ).toEqual({
    resume: [sentBack("early", 2), sentBack("late", 9)],
    start: [queued("a")],
  });
});

test("with every slot taken, work sent back waits instead of running over the limit", () => {
  // The soak: four working and a fifth sent back for fixes. It waits its turn.
  expect(
    planSlots({
      limit: 4,
      active: 4,
      resuming: [sentBack("fix", 1)],
      queue: [queued("a")],
      now: 100,
    })
  ).toEqual({ resume: [], start: [] });
});

test("a queued task being set up isn't started twice, and one that failed to start waits before it's tried again", () => {
  const now = 10 * RETRY_START_MS;
  const plan = planSlots({
    limit: 4,
    active: 0,
    resuming: [],
    queue: [
      queued("setting-up", { starting: { slug: "x", at: now } }),
      queued("just-failed", { failed: { error: "locked", at: now - 1000 } }),
      queued("failed-a-while-ago", {
        failed: { error: "locked", at: now - RETRY_START_MS },
      }),
      queued("fresh"),
    ],
    now,
  });
  expect(plan.start.map((task) => task.id)).toEqual([
    "failed-a-while-ago",
    "fresh",
  ]);
});
