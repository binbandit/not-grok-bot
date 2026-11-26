import { expect, test } from "bun:test";
import { findQueued, takeStartable } from "@/task-queue";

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
