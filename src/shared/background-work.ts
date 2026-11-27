import { PROVIDER_NAMES } from "@/shared/models";
import type { SittingOut, UsageTotals } from "@/shared/plans";
import { whenItResets } from "@/shared/plans";
import type { ProviderId } from "@/shared/types";

// Background work (routine runs, task bots' work, a teammate's queued
// message) runs on the bot's own plan or waits: it never moves to another
// plan, and a bot's daily cap stops it for the day. What the main process
// decides is in agent/background-work.ts; this is what the human reads.

/** Why a bot's background work isn't running right now, and when it tries again (ms). */
export type BackgroundHold =
  /** Its own plan is out, so it waits for it instead of using another. */
  | { reason: "plan"; provider: ProviderId; out: SittingOut; retryAt: number }
  /** It used up today's turns of background work. */
  | { reason: "cap"; cap: number; retryAt: number };

/** What a bot's details show about its day: what it used and whether its background work waits. */
export type BotUsage = {
  /** Everything it used today, on every provider. */
  today: UsageTotals;
  /** Turns of background work today, which its cap counts. */
  backgroundTurns: number;
  /** Each routine's runs today (as `turns`) and what they used, by routine id. */
  routines: Record<string, UsageTotals>;
  hold: BackgroundHold | null;
};

/** The daily caps the details offer; any other number set elsewhere still works. */
export const BACKGROUND_CAPS = [10, 25, 50, 100, 250, 500, 1000] as const;

const turns = (count: number) => `${count} turn${count === 1 ? "" : "s"}`;

/** What a bot's own plan is called in a sentence: "your Claude plan", or "the AI gateway's quota". */
const planOf = (provider: ProviderId) =>
  provider === "gateway"
    ? "the AI gateway's quota"
    : `your ${PROVIDER_NAMES[provider]} plan`;

/**
 * Says plainly why background work waits and until when: "Waits for your
 * Claude plan to reset at 3:10 PM", or "Stopped for today after 50 turns".
 */
export function describeHold(
  hold: BackgroundHold,
  now = new Date(),
  locale?: string
) {
  if (hold.reason === "cap") {
    return `Stopped for today after ${turns(hold.cap)}. It starts again tomorrow.`;
  }
  const { provider, out } = hold;
  const again = `trying again ${whenItResets(new Date(hold.retryAt), now, locale)}`;
  switch (out.refusal) {
    case "plan-limit":
      return out.known
        ? `Waits for ${planOf(provider)} to reset ${whenItResets(new Date(out.until), now, locale)}`
        : `Waits for ${planOf(provider)} to reset, ${again}`;
    case "busy":
      return provider === "gateway"
        ? `Waits while the AI gateway is rate limiting, ${again}`
        : `Waits while ${PROVIDER_NAMES[provider]} is busy, ${again}`;
    case "signed-out":
      switch (provider) {
        case "gateway":
          return "Waits for the AI gateway to take its key (Settings → Models)";
        case "claude":
          return "Waits for Claude Code to be signed in (Settings → Models)";
        default:
          return `Waits for ${PROVIDER_NAMES[provider]} to be signed in (Settings → Models)`;
      }
  }
}
