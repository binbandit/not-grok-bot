import type { ToolSet } from "ai";
import type { HistoryLine } from "@/agent/history";
import type { ProviderStatus } from "@/shared/api";
import type { PlanWindow } from "@/shared/plans";
import type { Effort } from "@/shared/types";

/** One bot turn, in terms every engine understands. */
export type TurnRequest = {
  /** The provider's model ID; empty means the provider's default. */
  model: string;
  /** How hard to think; unset leaves it to the model. Only Claude and Codex use it. */
  effort?: Effort;
  /** Nobody is waiting on it (a routine, a task bot): engines that can cap its output do. */
  background?: boolean;
  instructions: string;
  /** The chat so far, oldest first. */
  history: HistoryLine[];
  /** Ends the latest message: why the turn started, and what's true right now (the time, say). */
  note: string;
  /**
   * The bot's chat, for engines that keep a thread of their own between
   * turns: `key` names it, and `since` is what the chat added since this
   * provider and model took the last turn there (less what the bot did during
   * it), or null when the history no longer lines up with that turn: start
   * over from `history` then.
   */
  thread?: { key: string; since: HistoryLine[] | null };
  tools: ToolSet;
  /** Tools after which the turn ends, because the bot waits on the human (ask_user). */
  endsTurn: readonly string[];
  maxSteps: number;
  /** The bot's workspace. */
  cwd: string;
  signal: AbortSignal;
};

/**
 * What a turn streams back for the chat: text as it's written and where each
 * bubble ends, and the same for reasoning, for models that share theirs. A
 * reasoning stretch may start well before its first words (summaries lag
 * behind), so its start is a part of its own.
 */
export type ChatPart =
  | { type: "text-delta"; text: string }
  | { type: "text-end" }
  | { type: "reasoning-start" }
  | { type: "reasoning-delta"; text: string }
  | { type: "reasoning-end" };

/**
 * Everything a turn streams back: the chat's parts, plus what the engine
 * reports about the plan: tokens (and Copilot's premium requests) as they're
 * used, which add up across a turn, and the plan's current usage window.
 */
export type TurnPart =
  | ChatPart
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      premiumRequests?: number;
    }
  | ({ type: "window" } & PlanWindow);

export type Engine = {
  stream: (request: TurnRequest) => AsyncIterable<TurnPart>;
  /** A single answer with no tools, for small jobs like drafting a skill. */
  complete: (request: {
    model: string;
    instructions: string;
    prompt: string;
  }) => Promise<string>;
};

/** An engine that runs on a subscription through an app on this Mac. */
export type SubscriptionEngine = Engine & {
  status: () => Promise<ProviderStatus>;
};
