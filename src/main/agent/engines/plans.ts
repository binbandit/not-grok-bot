import type {
  PlanState,
  PlansInfo,
  PlanWindow,
  SittingOut,
  UsageEntry,
  UsageTotals,
} from "@/shared/plans";
import { addUsage, dayKey, NO_USAGE } from "@/shared/plans";
import type { ProviderId } from "@/shared/types";
import type { Store } from "@/store";

// Each provider's plan as the app has seen it (sitting out after a refusal, its
// latest usage window) and the team's usage, all in the app's own database. It
// reads the database every time, so the runner and the API can each make one.

const KEY = "plans";
/** How many days of usage are kept. */
const KEEP_DAYS = 90;
/** Where today's background turns and routine runs are counted. */
const WORK_KEY = "work";

type Plans = Partial<Record<ProviderId, PlanState>>;

/** One day's work by kind: background turns per bot (what a cap counts) and runs per routine. */
export type DayWork = {
  day: string;
  background: Record<string, number>;
  /** Each routine's runs (as `turns`) and what they used, by routine id. */
  routines: Record<string, UsageTotals>;
};

export function createPlans(store: Store) {
  const read = () => store.readState<Plans>(KEY) ?? {};
  const change = (
    provider: ProviderId,
    next: (state: PlanState) => PlanState
  ) => {
    const plans = read();
    store.writeState(KEY, {
      ...plans,
      [provider]: next(plans[provider] ?? {}),
    });
  };
  let prunedOn: string | null = null;
  /** The day's background turns and routine runs; each day starts from nothing. */
  const workOn = (at = new Date()): DayWork => {
    const day = dayKey(at);
    const work = store.readState<DayWork>(WORK_KEY);
    return work?.day === day ? work : { day, background: {}, routines: {} };
  };

  return {
    /** The providers sitting out turns, and until when. */
    sittingOut(): Partial<Record<ProviderId, SittingOut>> {
      return Object.fromEntries(
        Object.entries(read()).flatMap(([provider, state]) =>
          state.out ? [[provider, state.out]] : []
        )
      );
    },

    sitOut(provider: ProviderId, out: SittingOut) {
      change(provider, (state) => ({ ...state, out }));
    },

    /** A provider took a turn, so it's back. */
    back(provider: ProviderId) {
      if (read()[provider]?.out) {
        change(provider, ({ window }) => ({ window }));
      }
    },

    /** A provider out for its sign-in is back once it's signed in. */
    signedIn(provider: ProviderId) {
      if (read()[provider]?.out?.refusal === "signed-out") {
        change(provider, ({ window }) => ({ window }));
      }
    },

    noteWindow(provider: ProviderId, window: PlanWindow) {
      change(provider, (state) => ({ ...state, window }));
    },

    /** Adds one turn's (or one refused attempt's) usage to its day. */
    record(entry: Omit<UsageEntry, "day">, at = new Date()) {
      const day = dayKey(at);
      store.usage.add({ ...entry, day });
      if (prunedOn !== day) {
        prunedOn = day;
        const oldest = new Date(at);
        oldest.setDate(oldest.getDate() - KEEP_DAYS);
        store.usage.prune(dayKey(oldest));
      }
    },

    /** Counts one attempt's work toward the day's background turns and its routine's runs. */
    countWork(
      entry: {
        botId: string;
        background: boolean;
        routineId?: string;
        used: UsageTotals;
      },
      at = new Date()
    ) {
      if (!(entry.background || entry.routineId)) {
        return;
      }
      const work = workOn(at);
      const { botId, routineId, used } = entry;
      store.writeState(WORK_KEY, {
        ...work,
        background: entry.background
          ? {
              ...work.background,
              [botId]: (work.background[botId] ?? 0) + used.turns,
            }
          : work.background,
        routines: routineId
          ? {
              ...work.routines,
              [routineId]: addUsage(work.routines[routineId] ?? NO_USAGE, used),
            }
          : work.routines,
      } satisfies DayWork);
    },

    work: workOn,

    /** Today's usage and what's known of each plan, minus what has already passed. */
    info(now = new Date()): PlansInfo {
      const day = dayKey(now);
      const time = now.getTime();
      const plans = Object.fromEntries(
        Object.entries(read()).map(([provider, { out, window }]) => [
          provider,
          {
            out: out && out.until > time ? out : undefined,
            window: window && window.resetsAt > time ? window : undefined,
          },
        ])
      );
      return { day, usage: store.usage.on(day), plans };
    },
  };
}

export type PlansStore = ReturnType<typeof createPlans>;
