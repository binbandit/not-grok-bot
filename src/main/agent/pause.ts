import type { ToolSet } from "ai";
import type { LoggedJob } from "@/agent/turns";

// Pausing the team stops new turns from starting and stops running ones at
// their next step, without losing anything: a stopped turn goes back to the
// front of its bot's queue and carries on when the human resumes.

/** The abort reason of a turn that stopped at a step because the team was paused. */
export const PAUSED = Symbol("paused");

/** Added to a turn picked back up after a pause stopped it partway. */
export const PAUSE_NOTE =
  "[The team was paused partway through this, just before your next step, which didn't run. Your messages and tool results above show how far you got. Carry on without redoing finished steps.]";

/** A turn a pause stopped partway, ready to run again. The note goes on once, however often it's paused. */
export function pausedMidway(job: LoggedJob): LoggedJob {
  if (job.trigger?.includes(PAUSE_NOTE)) {
    return job;
  }
  return {
    ...job,
    trigger: job.trigger ? `${job.trigger}\n\n${PAUSE_NOTE}` : PAUSE_NOTE,
  };
}

/**
 * A turn's tools that end it at its next step while the team is paused: the
 * tool doesn't run, and `stop` ends the turn there. A step already running
 * (a command, an approval it waits on) finishes first.
 */
export function stoppingWhenPaused(
  tools: ToolSet,
  isPaused: () => boolean,
  stop: () => void
): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const { execute } = tool;
      if (!execute) {
        return [name, tool];
      }
      return [
        name,
        {
          ...tool,
          execute: (input, options) => {
            if (!isPaused()) {
              return execute(input, options);
            }
            stop();
            return "The team is paused, so this didn't run.";
          },
        } satisfies typeof tool,
      ];
    })
  );
}
