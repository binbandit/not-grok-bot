import type { QueuedTask } from "@/shared/types";

// A project runs a limited number of task bots at once. The rest of its work
// waits in a first-in, first-out queue and starts as slots free up. Work sent
// back for fixes while every slot is taken waits too, ahead of new tasks.

/** How long a task that couldn't be set up waits before it's tried again. */
export const RETRY_START_MS = 2 * 60_000;

/**
 * Splits a queue into what can start now and what keeps waiting. `active` is
 * how many task bots are working (or being set up).
 */
export function takeStartable<T>(
  queue: readonly T[],
  limit: number,
  active: number
): { start: T[]; waiting: T[] } {
  const free = Math.max(0, limit - active);
  return { start: queue.slice(0, free), waiting: queue.slice(free) };
}

/**
 * What fills a project's free slots: task bots sent back for fixes first,
 * oldest first, then queued tasks in order. A queued task already being set
 * up is left alone, and one that failed to start waits out RETRY_START_MS.
 */
export function planSlots<
  Bot extends { resume?: { at: number } },
  Task extends Pick<QueuedTask, "starting" | "failed">,
>({
  limit,
  active,
  resuming,
  queue,
  now,
}: {
  limit: number;
  active: number;
  resuming: readonly Bot[];
  queue: readonly Task[];
  now: number;
}): { resume: Bot[]; start: Task[] } {
  const oldestFirst = resuming.toSorted(
    (a, b) => (a.resume?.at ?? 0) - (b.resume?.at ?? 0)
  );
  const resume = takeStartable(oldestFirst, limit, active).start;
  const ready = queue.filter(
    (task) =>
      !task.starting && (!task.failed || now - task.failed.at >= RETRY_START_MS)
  );
  return {
    resume,
    start: takeStartable(ready, limit, active + resume.length).start,
  };
}

/** Finds a queued task by its id or title, whole or in part. */
export function findQueued<T extends { title: string; id: string }>(
  queue: readonly T[],
  wanted: string
): T | undefined {
  const needle = wanted.trim().toLowerCase();
  if (!needle) {
    return;
  }
  return (
    queue.find(
      (task) => task.id === wanted || task.title.toLowerCase() === needle
    ) ?? queue.find((task) => task.title.toLowerCase().includes(needle))
  );
}
