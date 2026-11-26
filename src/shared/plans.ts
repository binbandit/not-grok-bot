import type { ProviderId, Settings } from "@/shared/types";

// What the app knows about each provider's plan (when it's out and when it's
// back) and how much the team used it, counted on this Mac and never sent anywhere.

/**
 * Why a provider turned a turn away, when it's something another provider can
 * take instead: a used-up plan, a busy service, or a sign-in.
 */
export type Refusal = "plan-limit" | "busy" | "signed-out";

/** A provider that turned a turn away, sitting out turns until `until` (ms). */
export type SittingOut = {
  refusal: Refusal;
  /** When it turned the turn away. Each refusal starts a new stretch. */
  since: number;
  until: number;
  /** Whether `until` is when the provider said it's back, rather than a guess. */
  known: boolean;
};

/** A plan's current usage window, as its provider last reported it. */
export type PlanWindow = {
  /** When the window resets (ms). */
  resetsAt: number;
  /** How much of it is used, 0 to 100; null when the provider doesn't say. */
  usedPercent: number | null;
};

export type PlanState = { out?: SittingOut; window?: PlanWindow };

/** Counts that add up across turns. */
export type UsageTotals = {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  /** GitHub Copilot's premium requests (with each model's multiplier). */
  premiumRequests: number;
};

/** One bot's use of one provider on one day (local time). */
export type UsageEntry = UsageTotals & {
  /** "2026-11-26". */
  day: string;
  provider: ProviderId;
  botId: string;
  projectId: string | null;
};

/** What Settings → Models shows: today's usage and each plan's state. */
export type PlansInfo = {
  day: string;
  usage: UsageEntry[];
  plans: Partial<Record<ProviderId, PlanState>>;
};

const DAY_MS = 86_400_000;

/** Calendar days from one moment to another, in local time. */
function daysBetween(from: Date, to: Date) {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((end.getTime() - start.getTime()) / DAY_MS);
}

/** A moment as its day (none for today) and time, in local time. */
function momentOf(at: Date, now: Date, locale?: string) {
  const time = at.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });
  const days = daysBetween(now, at);
  if (days <= 0) {
    return { day: null, time };
  }
  if (days === 1) {
    return { day: "tomorrow", time };
  }
  const day =
    days < 7
      ? at.toLocaleDateString(locale, { weekday: "long" })
      : at.toLocaleDateString(locale, { month: "short", day: "numeric" });
  return { day, time };
}

/** "at 4:30 PM", "tomorrow at 9:00 AM", "on Friday at 9:00 AM" or "on Dec 3 at 9:00 AM". */
export function whenItResets(at: Date, now = new Date(), locale?: string) {
  const { day, time } = momentOf(at, now, locale);
  if (!day) {
    return `at ${time}`;
  }
  return day === "tomorrow" ? `${day} at ${time}` : `on ${day} at ${time}`;
}

/** What follows "until": "4:30 PM", "tomorrow at 9:00 AM", "Friday at 9:00 AM" or "Dec 3 at 9:00 AM". */
export function untilWhen(at: Date, now = new Date(), locale?: string) {
  const { day, time } = momentOf(at, now, locale);
  return day ? `${day} at ${time}` : time;
}

/** GitHub Copilot's premium requests come back at midnight UTC on the 1st of each month. */
export const premiumRequestsReset = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

/** A local calendar day as "2026-11-26". */
export function dayKey(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const NO_USAGE: UsageTotals = {
  turns: 0,
  inputTokens: 0,
  outputTokens: 0,
  premiumRequests: 0,
};

export const addUsage = (a: UsageTotals, b: UsageTotals): UsageTotals => ({
  turns: a.turns + b.turns,
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  premiumRequests: a.premiumRequests + b.premiumRequests,
});

/** Totals per key, busiest first (by turns, then tokens). */
function totalsBy<K>(entries: UsageEntry[], keyOf: (entry: UsageEntry) => K) {
  const totals = new Map<K, UsageTotals>();
  for (const entry of entries) {
    const key = keyOf(entry);
    totals.set(key, addUsage(totals.get(key) ?? NO_USAGE, entry));
  }
  return [...totals]
    .map(([key, sum]) => ({ key, ...sum }))
    .sort(
      (a, b) =>
        b.turns - a.turns ||
        b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens)
    );
}

/** A day's usage overall, and by provider, project and bot. */
export function summarizeUsage(entries: UsageEntry[]) {
  return {
    total: entries.reduce<UsageTotals>(addUsage, NO_USAGE),
    providers: totalsBy(entries, (entry) => entry.provider),
    projects: totalsBy(entries, (entry) => entry.projectId),
    bots: totalsBy(entries, (entry) => entry.botId),
  };
}

/** The team's providers in the order they take turns: the default, then its fallbacks. */
export const teamOrder = (
  settings: Pick<Settings, "provider" | "fallback">
): ProviderId[] => [
  settings.provider,
  ...settings.fallback.filter((provider) => provider !== settings.provider),
];
