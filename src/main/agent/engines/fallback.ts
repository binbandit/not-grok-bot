import { modelFor, PROVIDER_NAMES, teamModel } from "@/shared/models";
import type { Refusal, SittingOut } from "@/shared/plans";
import { teamOrder, untilWhen } from "@/shared/plans";
import type { Bot, ModelRef, ProviderId, Settings } from "@/shared/types";

// When a provider turns a turn away (its plan's limit, a busy service, a
// sign-in), the next provider in the team's order takes it, and the one that
// refused sits out later turns until it's back. Background work is the
// exception: it waits for its own provider instead (see background-work.ts).
// These are the decisions; the runner acts on them in provider-turns.ts.

/** How long a provider sits out when it didn't say when it's back. */
const GUESSED_MS: Record<Refusal, number> = {
  "plan-limit": 5 * 60_000,
  busy: 60_000,
  "signed-out": 5 * 60_000,
};

/**
 * However far off a reset is, a provider gets another try this often: a plan
 * topped up or upgraded shouldn't wait out the week its old limit said.
 */
const RETRY_MS = 30 * 60_000;

/**
 * The models a bot's turn may run on, in order: its own, then the rest of the
 * team's order. A bot on a provider outside that order (pinned to one the team
 * doesn't fall back between) stays on it. Fallbacks use the team's model for
 * their provider, since the bot's own model is the refusing provider's.
 */
export function turnModels(
  settings: Settings,
  bot?: Pick<Bot, "model">
): ModelRef[] {
  const own = modelFor(settings, bot);
  const order = teamOrder(settings);
  if (!order.includes(own.provider)) {
    return [own];
  }
  return [
    own,
    ...order
      .filter((provider) => provider !== own.provider)
      .map((provider) => teamModel(settings, provider)),
  ];
}

/** When a provider sitting out gets its next try: its reset, or sooner when that's far off. */
export const backAt = (out: SittingOut) =>
  Math.min(out.until, out.since + RETRY_MS);

/** Whether a provider is sitting out a turn starting now. */
export const isSittingOut = (out: SittingOut | undefined, now: number) =>
  out !== undefined && now < backAt(out);

/**
 * Which of a turn's models to try, in order: those whose providers aren't
 * sitting out. When every one is, the turn tries its own anyway, since nothing
 * else could take it and the reset may have come early.
 */
export function modelsToTry(
  models: ModelRef[],
  out: Partial<Record<ProviderId, SittingOut>>,
  now: number
) {
  const ready = models.filter(
    (model) => !isSittingOut(out[model.provider], now)
  );
  return ready.length > 0 ? ready : models.slice(0, 1);
}

/** A provider that just turned a turn away sits out until it said it's back, or a short while. */
export function sitOut(
  refusal: Refusal,
  resetsAt: number | null,
  now: number
): SittingOut {
  const known = resetsAt !== null && resetsAt > now;
  return {
    refusal,
    since: now,
    until: known ? resetsAt : now + GUESSED_MS[refusal],
    known,
  };
}

/** A provider's name inside a sentence: "Claude", or "the AI gateway". */
const nameOf = (provider: ProviderId) =>
  provider === "gateway" ? "the AI gateway" : PROVIDER_NAMES[provider];

const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** Why a provider isn't taking turns, as the start of a sentence. */
function whyOut(
  provider: ProviderId,
  out: SittingOut,
  now: Date,
  locale?: string
) {
  const until = out.known
    ? ` until ${untilWhen(new Date(out.until), now, locale)}`
    : "";
  switch (out.refusal) {
    case "plan-limit":
      return provider === "gateway"
        ? `The AI gateway's quota is used up${until}`
        : `${PROVIDER_NAMES[provider]}'s plan limit is reached${until}`;
    case "busy":
      return provider === "gateway"
        ? "The AI gateway is rate limiting requests"
        : `${PROVIDER_NAMES[provider]} is busy`;
    case "signed-out":
      switch (provider) {
        case "gateway":
          return "The AI gateway turned down its key";
        case "claude":
          return "Claude Code isn't signed in";
        default:
          return `${PROVIDER_NAMES[provider]} isn't signed in`;
      }
  }
}

/** The quiet line a chat gets when background work waits for its own plan: "Claude's plan limit is reached until 4:30 PM, so this waits for it". */
export function waitLine(
  provider: ProviderId,
  out: SittingOut,
  now = new Date(),
  locale?: string
) {
  return `${whyOut(provider, out, now, locale)}, so this waits for it`;
}

/** The quiet line a chat gets when a turn moves on: "Claude's plan limit is reached until 4:30 PM, so ChatGPT took this turn". */
export function handOffLine(
  from: ProviderId,
  out: SittingOut,
  to: ProviderId,
  now = new Date(),
  locale?: string
) {
  return `${whyOut(from, out, now, locale)}, so ${nameOf(to)} took this turn`;
}

/** What the chat says when every provider a turn tried failed: the first's reason, then each fallback's. */
export function failedEverywhere(
  failures: { provider: ProviderId; message: string }[]
) {
  return failures
    .map(({ provider, message }, index) =>
      index === 0
        ? message
        : `${capitalized(nameOf(provider))} couldn't take it either: ${message}`
    )
    .join(" ");
}
