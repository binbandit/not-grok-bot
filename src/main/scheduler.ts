import { Cron } from "croner";
import type { Routine } from "@/shared/types";
import type { Store } from "@/store";

// Routines run while the app is open (it keeps running in the menu bar/dock
// after its window closes).

export function nextRun(cron: string): number | null {
  const next = new Cron(cron, { paused: true }).nextRun();
  return next ? next.getTime() : null;
}

/**
 * Runs each enabled routine on its schedule. `run` may take a while (checking
 * what a routine watches); a routine whose last run is still going skips the
 * tick rather than piling up.
 */
export function createScheduler(
  store: Store,
  run: (routine: Routine) => void | Promise<void>
) {
  let jobs: Cron[] = [];

  function sync() {
    for (const job of jobs) {
      job.stop();
    }
    jobs = store.routines
      .all()
      .filter((routine) => routine.enabled)
      .flatMap((routine) => {
        try {
          return [
            new Cron(routine.cron, { protect: true }, () => {
              const latest = store.routines.get(routine.id);
              if (latest?.enabled) {
                return run(latest);
              }
            }),
          ];
        } catch {
          return [];
        }
      });
  }

  return {
    sync,
    /** When the next enabled routine is due, or null when none is scheduled. */
    nextDue(): number | null {
      const times = jobs.flatMap((job) => job.nextRun()?.getTime() ?? []);
      return times.length > 0 ? Math.min(...times) : null;
    },
    stop() {
      for (const job of jobs) {
        job.stop();
      }
      jobs = [];
    },
  };
}
