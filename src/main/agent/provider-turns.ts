import type { ToolSet } from "ai";
import { backgroundHold } from "@/agent/background-work";
import { refusalOf } from "@/agent/engines/failures";
import {
  failedEverywhere,
  handOffLine,
  isSittingOut,
  modelsToTry,
  sitOut,
  turnModels,
  waitLine,
} from "@/agent/engines/fallback";
import { createPlans } from "@/agent/engines/plans";
import type { ChatPart, Engine, TurnRequest } from "@/agent/engines/types";
import type { Chat } from "@/chat";
import { describeError } from "@/errors";
import { log } from "@/logs";
import type { SittingOut, UsageTotals } from "@/shared/plans";
import { addUsage, NO_USAGE } from "@/shared/plans";
import type { Bot, ModelRef, ProviderId } from "@/shared/types";
import type { Store } from "@/store";

// A turn runs on the bot's provider. When that one turns it away (its plan's
// limit, a busy service, a sign-in), the next provider in the team's order
// takes the same turn, the chat gets one quiet line saying so, and the one
// that refused sits out later turns until it's back. Background work never
// moves on: it stops with WaitingForPlan, and the runner puts it back in line
// until its own provider is back (see background-work.ts). Every attempt's
// usage is counted on this Mac.

/** Added to a turn picked up by another provider after the first got partway. */
const PARTWAY_NOTE =
  "[Your last attempt at this turn stopped partway, so some of it may already be done. Check where things stand, then carry on without redoing finished steps.]";

/** Why background work stopped: its own provider is out, and it waits for it rather than using another. */
export class WaitingForPlan extends Error {
  readonly provider: ProviderId;
  readonly out: SittingOut;
  /** Whether the turn got partway first, so picking it back up needs to say so. */
  readonly partway: boolean;

  constructor(provider: ProviderId, out: SittingOut, partway: boolean) {
    super(`Waiting for ${provider} to be back`);
    this.provider = provider;
    this.out = out;
    this.partway = partway;
  }
}

/** What the runner gives a turn: how to set up each attempt, and where its chat parts go. */
export type ProviderTurn = {
  bot: Bot;
  conversationId: string;
  signal: AbortSignal;
  /** Whether nobody is waiting on it right now; asked again whenever it matters. */
  background: () => boolean;
  /** The routine this turn runs, whose runs are counted. */
  routineId?: string;
  /** Sets up an attempt on `model`; `note` goes under the turn's trigger. */
  prepare: (
    model: ModelRef,
    note: string | null
  ) => Promise<{ engine: Engine; request: TurnRequest }>;
  onPart: (part: ChatPart) => void;
  /** An attempt ended early: whatever it was writing is done. */
  onCutOff: () => void;
};

/** A bot's tools, telling `onCall` whenever one runs. */
function noticing(tools: ToolSet, onCall: () => void): ToolSet {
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
          execute: (...args: Parameters<typeof execute>) => {
            onCall();
            return execute(...args);
          },
        },
      ];
    })
  );
}

export function createProviderTurns(store: Store, chat: Chat) {
  const plans = createPlans(store);
  /** The chats already told a provider is out (by hand-off or wait), until it takes a turn again. */
  const told = new Map<ProviderId, Set<string>>();

  /** Says once per chat that a provider is out, and who took the turn instead or that it waits (`to` null). */
  function tell(
    turn: ProviderTurn,
    from: ProviderId,
    out: SittingOut,
    to: ProviderId | null
  ) {
    const chats = told.get(from) ?? new Set<string>();
    told.set(from, chats);
    // Waiting and handing off are each worth saying once: a chat that heard one hasn't heard the other.
    const key = to ? turn.conversationId : `wait:${turn.conversationId}`;
    if (chats.has(key)) {
      return;
    }
    chats.add(key);
    chat.post({
      kind: "event",
      conversationId: turn.conversationId,
      // The app's note, not the bot's: as the bot's own line it would read in
      // the turn's history as if the bot had already answered.
      botId: null,
      icon: "info",
      text: to ? handOffLine(from, out, to) : waitLine(from, out),
    });
  }

  const record = (
    turn: ProviderTurn,
    provider: ProviderId,
    used: UsageTotals
  ) => {
    plans.record({
      provider,
      botId: turn.bot.id,
      projectId: turn.bot.projectId ?? null,
      ...used,
    });
    plans.countWork({
      botId: turn.bot.id,
      background: turn.background(),
      routineId: turn.routineId,
      used,
    });
  };

  /**
   * Runs one attempt; resolves once the provider finished the turn. Any output
   * or tool call means the turn got partway, which a later attempt hears of.
   */
  async function attempt(
    turn: ProviderTurn,
    model: ModelRef,
    progress: { partway: boolean }
  ) {
    let used: UsageTotals = { ...NO_USAGE, turns: 1 };
    try {
      const { engine, request } = await turn.prepare(
        model,
        progress.partway ? PARTWAY_NOTE : null
      );
      // A Stop while connectors loaded fired before any engine could hear it.
      turn.signal.throwIfAborted();
      const tools = noticing(request.tools, () => {
        progress.partway = true;
      });
      for await (const part of engine.stream({ ...request, tools })) {
        if (part.type === "usage") {
          used = addUsage(used, {
            turns: 0,
            inputTokens: part.inputTokens,
            outputTokens: part.outputTokens,
            premiumRequests: part.premiumRequests ?? 0,
          });
        } else if (part.type === "window") {
          plans.noteWindow(model.provider, {
            resetsAt: part.resetsAt,
            usedPercent: part.usedPercent,
          });
        } else {
          progress.partway = true;
          turn.onPart(part);
        }
      }
    } catch (error) {
      // A refused turn wasn't taken, though any tokens it used still count.
      const refused = turn.signal.aborted ? null : refusalOf(error);
      record(turn, model.provider, refused ? { ...used, turns: 0 } : used);
      throw error;
    }
    record(turn, model.provider, used);
  }

  /**
   * After a failed attempt: whether `next` may take the turn. A provider that
   * refused sits out, and background work waits for it instead of moving on.
   */
  function handOff(
    turn: ProviderTurn,
    model: ModelRef,
    error: unknown,
    next: ModelRef | undefined,
    partway: boolean
  ) {
    const refused = refusalOf(error);
    const on = `${model.provider} (${model.model || "default model"})`;
    if (!refused) {
      log.error(
        "turn",
        // The log's summary of the error says what failed, not the provider's words.
        `${turn.bot.name}'s turn failed on ${on}`,
        error
      );
      return false;
    }
    const out = sitOut(refused.refusal, refused.resetsAt, Date.now());
    plans.sitOut(model.provider, out);
    if (turn.background()) {
      log.warn(
        "turn",
        `${turn.bot.name}'s background turn was turned away on ${on} (${refused.refusal}); it waits for it`
      );
      tell(turn, model.provider, out, null);
      throw new WaitingForPlan(model.provider, out, partway);
    }
    log.warn(
      "turn",
      `${turn.bot.name}'s turn was turned away on ${on} (${refused.refusal})${next ? `; ${next.provider} takes it` : ""}`
    );
    if (next) {
      tell(turn, model.provider, out, next.provider);
    }
    return true;
  }

  return {
    /** Why a bot's background work can't run right now, if it can't (see background-work.ts). */
    hold: (bot: Bot, now = new Date()) =>
      backgroundHold({ plans, settings: store.settings() }, bot, now),

    /**
     * Runs a turn on the first provider that takes it. Throws why none did, or
     * WaitingForPlan when it's background work and its own provider is out.
     */
    async run(turn: ProviderTurn) {
      const models = turnModels(store.settings(), turn.bot);
      const [own] = models;
      const skipped = own && plans.sittingOut()[own.provider];
      // Background work doesn't try anyone else; it waits for its own provider.
      if (
        own &&
        skipped &&
        isSittingOut(skipped, Date.now()) &&
        turn.background()
      ) {
        throw new WaitingForPlan(own.provider, skipped, false);
      }
      const queue = modelsToTry(models, plans.sittingOut(), Date.now());
      // The bot's own provider sitting out this turn is worth a line too.
      const [first] = queue;
      if (own && skipped && first && first.provider !== own.provider) {
        tell(turn, own.provider, skipped, first.provider);
      }

      const failures: { provider: ProviderId; error: unknown }[] = [];
      const progress = { partway: false };
      for (const [index, model] of queue.entries()) {
        try {
          // biome-ignore lint/performance/noAwaitInLoops: each provider tries only once the one before it refused.
          await attempt(turn, model, progress);
          plans.back(model.provider);
          told.delete(model.provider);
          return;
        } catch (error) {
          turn.onCutOff();
          if (turn.signal.aborted) {
            throw error;
          }
          failures.push({ provider: model.provider, error });
          if (
            !handOff(turn, model, error, queue[index + 1], progress.partway)
          ) {
            break;
          }
        }
      }
      throw whyNoneTookIt(failures);
    },
  };
}

/** One failure as it was (so the chat reads it as usual), or every provider's reason. */
function whyNoneTookIt(failures: { provider: ProviderId; error: unknown }[]) {
  const [only, ...more] = failures;
  if (only && more.length === 0) {
    return only.error;
  }
  return new Error(
    failedEverywhere(
      failures.map(({ provider, error }) => ({
        provider,
        message: describeError(error),
      }))
    )
  );
}

export type ProviderTurns = ReturnType<typeof createProviderTurns>;
