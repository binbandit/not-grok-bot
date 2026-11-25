import { Cron } from "croner";
import type { Routine } from "@/shared/types";
import type { Store } from "@/store";

// Routines run while the app is open (it keeps running in the menu bar/dock
// after its window closes).

export function nextRun(cron: string): number | null {
  const next = new Cron(cron, { paused: true }).nextRun();
  return next ? next.getTime() : null;
}

export function createScheduler(store: Store, run: (routine: Routine) => void) {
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
                run(latest);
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
    stop() {
      for (const job of jobs) {
        job.stop();
      }
      jobs = [];
    },
  };
}
