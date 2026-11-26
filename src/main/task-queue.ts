// A project runs a limited number of task bots at once. The rest of its work
// waits in a first-in, first-out queue and starts as slots free up.

/**
 * Splits a queue into what can start now and what keeps waiting. `active` is
 * how many task bots are working (or being set up); it can exceed the limit
 * when finished work is sent back for fixes, and then nothing new starts.
 */
export function takeStartable<T>(
  queue: readonly T[],
  limit: number,
  active: number
): { start: T[]; waiting: T[] } {
  const free = Math.max(0, limit - active);
  return { start: queue.slice(0, free), waiting: queue.slice(free) };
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
