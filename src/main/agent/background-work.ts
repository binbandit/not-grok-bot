import { backAt, isSittingOut } from "@/agent/engines/fallback";
import type { PlansStore } from "@/agent/engines/plans";
import type { LoggedJob } from "@/agent/turns";
import type { BackgroundHold } from "@/shared/background-work";
import { modelFor } from "@/shared/models";
import type { Bot, Item, Settings } from "@/shared/types";

// Work nobody is waiting on runs on the bot's own plan or waits for it: it
// never moves to another plan when that one runs out, so a team's routines
// and task bots can't drain every plan the human has signed in. A bot's daily
// cap (Bot.backgroundCap) stops it for the rest of the day too.
//
// Background, by why the turn runs:
// - "routine": a routine run, whether its schedule or Run now started it.
// - "wake": a task bot's assignment, its chief hearing it reported (or
//   finished without reporting), work sent back for changes, a review after
//   approved work changed: the chief's and the app's own follow-ups.
// - "message": a teammate's message queued for later, when the turn that sent
//   it was background work itself (Job.background).
// - A teammate a background turn messages and waits on (message_bot): their
//   turn is part of the same background work.
//
// Not background, so a refused turn still moves to the next plan:
// - "user": the human's own messages (in the app, from `ngb`, a script or
//   another agent working for them) and their answers to a bot's question.
// - "mention": replies in a group chat, which always follow the human there.
// - "intro": a new bot's first turn, right after the human hired it.
// - Any turn in which the human answered an approval or took over the
//   screen: they're watching it now.
// Digests and standups aren't turns at all; the app writes them.

const BACKGROUND_KINDS: ReadonlySet<LoggedJob["kind"]> = new Set([
  "routine",
  "wake",
]);

/** Whether a queued turn is background work. */
export const isBackgroundJob = (job: Pick<LoggedJob, "kind" | "background">) =>
  job.background ?? BACKGROUND_KINDS.has(job.kind);

/** Whether the human answered one of the bot's approvals, or a takeover, at or after `since`. */
export const humanStepped = (
  items: readonly Item[],
  botId: string,
  since: number
) =>
  items.some(
    (item) =>
      item.createdAt >= since &&
      ((item.kind === "approval" &&
        item.botId === botId &&
        (item.status === "allowed" || item.status === "denied")) ||
        (item.kind === "takeover" &&
          item.botId === botId &&
          item.status === "done"))
  );

/** Local midnight after `now`, when a day's cap starts over. */
export function nextDay(now: Date) {
  const tomorrow = new Date(now);
  tomorrow.setHours(24, 0, 0, 0);
  return tomorrow.getTime();
}

/**
 * Why a bot's background work can't run right now, if it can't: today's cap
 * is used up (until midnight), or its own plan is sitting out (until it gets
 * another try). The cap comes first, since it lasts the rest of the day.
 */
export function backgroundHold(
  {
    plans,
    settings,
  }: { plans: Pick<PlansStore, "work" | "sittingOut">; settings: Settings },
  bot: Pick<Bot, "id" | "model" | "backgroundCap">,
  now = new Date()
): BackgroundHold | null {
  const cap = bot.backgroundCap;
  if (cap !== undefined && (plans.work(now).background[bot.id] ?? 0) >= cap) {
    return { reason: "cap", cap, retryAt: nextDay(now) };
  }
  const { provider } = modelFor(settings, bot);
  const out = plans.sittingOut()[provider];
  return out && isSittingOut(out, now.getTime())
    ? { reason: "plan", provider, out, retryAt: backAt(out) }
    : null;
}

/** What a bot that messaged a held teammate hears: the message waits for them. */
export function heldNote(name: string, hold: BackgroundHold) {
  const why =
    hold.reason === "cap"
      ? `${name} has stopped background work for today, so your message waits until tomorrow`
      : `${name}'s plan is out, so your message waits until it's back`;
  return `${why}. They'll message you back if it still needs an answer. Carry on with your own work, or end your turn.`;
}

/** Added to background work picked back up after its plan ran out partway through it. */
export const WAITED_NOTE =
  "[Your plan ran out partway through this, so it waited until the plan was back. Your messages and tool results above show how far you got. Check where things stand, then carry on without redoing finished steps.]";

/** A trigger with the note that the turn waited for its plan partway, once. */
export const withWaitedNote = (trigger: string | null) =>
  trigger?.includes(WAITED_NOTE)
    ? trigger
    : trigger
      ? `${trigger}\n\n${WAITED_NOTE}`
      : WAITED_NOTE;

/** A turn its plan cut off partway, ready to run again once it's back. The note goes on once. */
export const waitedMidway = (job: LoggedJob): LoggedJob => ({
  ...job,
  trigger: withWaitedNote(job.trigger),
});
