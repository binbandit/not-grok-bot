// Whether to keep the Mac awake. A Mac that sleeps mid-task leaves a bot
// stranded halfway through a change, and one asleep when a routine is due
// misses it, so the app holds off sleep only while that would happen.

/** How long before a routine is due the Mac stays awake for it. */
export const ROUTINE_LEAD_MS = 5 * 60_000;

export type AwakeState = {
  /** The General setting. */
  enabled: boolean;
  /** Bots taking a turn right now. */
  working: number;
  paused: boolean;
  /** When the next routine is due, if one is scheduled. */
  nextRoutineAt: number | null;
  now: number;
};

/**
 * Stay awake while any bot is working (even paused, as running turns finish
 * their step) or a routine that will run is due within a few minutes.
 */
export function shouldStayAwake(state: AwakeState): boolean {
  if (!state.enabled) {
    return false;
  }
  if (state.working > 0) {
    return true;
  }
  return (
    !state.paused &&
    state.nextRoutineAt !== null &&
    state.nextRoutineAt - state.now <= ROUTINE_LEAD_MS
  );
}
