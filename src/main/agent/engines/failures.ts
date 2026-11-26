import type {
  SDKAssistantMessageError,
  SDKRateLimitInfo,
} from "@anthropic-ai/claude-agent-sdk";
import type { ErrorData } from "@microsoft/copilot-sdk";
import { APICallError, RetryError } from "ai";
import type { Refusal } from "@/shared/plans";
import { whenItResets } from "@/shared/plans";

// Claude Code, Codex and Copilot explain failures in terminal terms ("You've hit your
// session limit · resets 4:30pm (America/Los_Angeles)", "/login"). These put
// the ones a person can act on (a plan's limit, a sign-in) in the app's words,
// with when to come back, and say which ones another provider could take over.

/**
 * A failed turn in the app's words. `refusal` is set when the provider turned
 * the turn away for a reason another provider wouldn't share (its plan's
 * limit, a busy service, its sign-in), and `resetsAt` (ms) is when a plan's
 * limit lifts, when the provider said.
 */
export class EngineFailure extends Error {
  readonly refusal: Refusal | null;
  readonly resetsAt: number | null;

  constructor(
    message: string,
    refusal: Refusal | null = null,
    resetsAt: number | null = null
  ) {
    super(message);
    this.name = "EngineFailure";
    this.refusal = refusal;
    this.resetsAt = resetsAt;
  }
}

export const CLAUDE_SIGNED_OUT =
  "Claude Code isn't signed in. Sign in from Settings → Models.";
const CODEX_SIGNED_OUT =
  "ChatGPT signed Codex out. Sign in again from Settings → Models.";

/** How Claude Code says it isn't signed in. */
export const SIGNED_OUT_ERROR =
  /\/login|not logged in|logged out|authenticat/iu;
/** How Claude Code says a plan's limit stopped it, now ("You've hit your session limit") and before ("Claude AI usage limit reached|<unix time>"). */
const CLAUDE_PLAN_LIMIT =
  /hit your [\w ]*limit|usage limit reached|out of (?:usage|extra usage)/iu;
/** "· resets 4:30pm (America/Los_Angeles)" in Claude Code's limit lines. */
const CLAUDE_RESETS = /resets (?<when>[^·]+?)\s*(?:·|$)/u;
/** The Unix time older Claude Code versions put after the message. */
const CLAUDE_LEGACY_RESET = /limit reached\|(?<at>\d{9,})/u;
/** "…or try again at 4:30 PM." in Codex's usage-limit message. */
const CODEX_TRY_AGAIN = /try again at (?<when>.+?)\.?\s*$/iu;

/** A Unix time in seconds as ms, when it's still to come. */
const futureMs = (resetsAt: number | null | undefined, now: Date) =>
  resetsAt && resetsAt * 1000 > now.getTime() ? resetsAt * 1000 : null;

/** When a limit lifts, from a time in ms; null when unknown. */
const resetPhrase = (at: number | null, now: Date, locale?: string) =>
  at ? whenItResets(new Date(at), now, locale) : null;

/** `when` reads like "at 4:30 PM"; null when nobody said. */
export const planLimitReached = (
  plan: "Claude" | "ChatGPT",
  when: string | null
) =>
  `Your ${plan} plan's limit is reached. ${when ? `It resets ${when}.` : "Try again once it resets."}`;

export type ClaudeTrouble = {
  /** The failed result's text, or its errors. */
  detail: string;
  /** What the turn's last API call failed with, from its assistant message. */
  error?: SDKAssistantMessageError;
  /** The latest rate limit news in the turn's stream. */
  limit?: SDKRateLimitInfo;
};

/** Why a Claude Code turn failed, in words the human can act on. */
export function claudeFailure(
  { detail, error, limit }: ClaudeTrouble,
  now = new Date(),
  locale?: string
): EngineFailure {
  const rejected = limit?.status === "rejected";
  if (CLAUDE_PLAN_LIMIT.test(detail) || (error === "rate_limit" && rejected)) {
    const legacy = Number(CLAUDE_LEGACY_RESET.exec(detail)?.groups?.at) || null;
    const resetsAt = futureMs(rejected ? limit.resetsAt : legacy, now);
    return new EngineFailure(
      planLimitReached(
        "Claude",
        resetPhrase(resetsAt, now, locale) ??
          CLAUDE_RESETS.exec(detail)?.groups?.when ??
          null
      ),
      "plan-limit",
      resetsAt
    );
  }
  if (error === "rate_limit" || error === "overloaded") {
    return new EngineFailure(
      "Claude is busy right now. Try again in a minute.",
      "busy"
    );
  }
  if (error === "authentication_failed" || SIGNED_OUT_ERROR.test(detail)) {
    return new EngineFailure(CLAUDE_SIGNED_OUT, "signed-out");
  }
  return new EngineFailure(`Claude Code: ${detail}`);
}

/** Codex's `TurnError`, as `error` notifications and failed turns carry it. */
export type CodexTurnError = {
  message: string;
  /** A string such as "usageLimitExceeded", or an object for HTTP failures. */
  codexErrorInfo?: unknown;
};

type RateLimitWindow = { usedPercent: number; resetsAt: number | null };

/** The account's usage windows, from `account/rateLimits/read`. */
export type CodexRateLimits = {
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
};

/** When every used-up window has reset, in Unix seconds; null when none is used up. */
function usedUpUntil(limits: CodexRateLimits | null) {
  const resets = [limits?.primary, limits?.secondary].flatMap((window) =>
    window && window.usedPercent >= 100 && window.resetsAt
      ? [window.resetsAt]
      : []
  );
  return resets.length > 0 ? Math.max(...resets) : null;
}

/** Why a Codex turn failed, in words the human can act on. */
export function codexFailure(
  error: CodexTurnError,
  limits: CodexRateLimits | null,
  now = new Date(),
  locale?: string
): EngineFailure {
  switch (error.codexErrorInfo) {
    case "usageLimitExceeded": {
      const said = CODEX_TRY_AGAIN.exec(error.message)?.groups?.when;
      const resetsAt = futureMs(usedUpUntil(limits), now);
      return new EngineFailure(
        planLimitReached(
          "ChatGPT",
          resetPhrase(resetsAt, now, locale) ?? (said ? `at ${said}` : null)
        ),
        "plan-limit",
        resetsAt
      );
    }
    case "rateLimitExceeded":
    case "serverOverloaded":
      return new EngineFailure(
        "ChatGPT is busy right now. Try again in a minute.",
        "busy"
      );
    case "unauthorized":
      return new EngineFailure(CODEX_SIGNED_OUT, "signed-out");
    default:
      return new EngineFailure(`Codex: ${error.message}`);
  }
}

export const COPILOT_SIGNED_OUT =
  "GitHub Copilot isn't signed in. Sign in from Settings → Models.";
const COPILOT_NO_PLAN =
  "This GitHub account can't use GitHub Copilot. Check its plan at github.com/settings/copilot, or sign in with another account from Settings → Models.";

/** What Copilot says about a failed request, from a `session.error` event or a refused call. */
export type CopilotTrouble = Pick<
  ErrorData,
  "errorType" | "errorCode" | "statusCode" | "message" | "remediation"
>;

/** Premium requests come back at midnight UTC on the 1st of each month. */
function nextMonthStart(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** Why a Copilot turn failed, in words the human can act on. */
export function copilotFailure(
  { errorType, errorCode, statusCode, message, remediation }: CopilotTrouble,
  now = new Date(),
  locale?: string
): EngineFailure {
  // HTTP 402 is Copilot's "no premium requests left" (an allowance or a budget).
  if (errorType === "quota" || statusCode === 402) {
    const resetsAt = nextMonthStart(now);
    return new EngineFailure(
      `Your GitHub Copilot plan is out of premium requests. They reset ${whenItResets(resetsAt, now, locale)}.`,
      "plan-limit",
      resetsAt.getTime()
    );
  }
  if (errorCode === "user_weekly_rate_limited") {
    return new EngineFailure(
      "GitHub Copilot's weekly rate limit is reached. Try again later, or pick another model in Settings → Models.",
      "plan-limit"
    );
  }
  if (errorType === "rate_limit" || statusCode === 429) {
    return new EngineFailure(
      "GitHub Copilot is busy right now. Try again in a minute.",
      "busy"
    );
  }
  if (
    errorType === "authentication" ||
    remediation === "sign_in" ||
    statusCode === 401
  ) {
    return new EngineFailure(COPILOT_SIGNED_OUT, "signed-out");
  }
  // An account without Copilot needs the human too, like a sign-in.
  if (
    errorType === "authorization" ||
    remediation === "switch_account" ||
    statusCode === 403
  ) {
    return new EngineFailure(COPILOT_NO_PLAN, "signed-out");
  }
  return new EngineFailure(`GitHub Copilot: ${message}`);
}

/** Seconds in a Retry-After header, as when to come back (ms). */
function retryAfter(headers: Record<string, string> | undefined, now: Date) {
  const seconds = Number(headers?.["retry-after"]);
  return Number.isFinite(seconds) && seconds > 0
    ? now.getTime() + seconds * 1000
    : null;
}

/**
 * Whether a failed turn was turned away for a reason another provider could
 * take it over: the engines' own failures say, and a gateway says so in HTTP.
 */
export function refusalOf(
  error: unknown,
  now = new Date()
): { refusal: Refusal; resetsAt: number | null } | null {
  if (error instanceof EngineFailure) {
    return error.refusal
      ? { refusal: error.refusal, resetsAt: error.resetsAt }
      : null;
  }
  // The AI SDK retries a while before it gives up; the last attempt says why.
  const failure = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(failure)) {
    return null;
  }
  const resetsAt = retryAfter(failure.responseHeaders, now);
  // OpenAI says a used-up account's quota with a 429 too.
  if (
    failure.statusCode === 402 ||
    failure.responseBody?.includes("insufficient_quota")
  ) {
    return { refusal: "plan-limit", resetsAt };
  }
  switch (failure.statusCode) {
    case 429:
      return { refusal: "busy", resetsAt };
    case 401:
    case 403:
      return { refusal: "signed-out", resetsAt: null };
    default:
      return null;
  }
}
