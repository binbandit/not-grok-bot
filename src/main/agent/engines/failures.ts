import type {
  SDKAssistantMessageError,
  SDKRateLimitInfo,
} from "@anthropic-ai/claude-agent-sdk";
import type { ErrorData } from "@microsoft/copilot-sdk";

// Claude Code, Codex and Copilot explain failures in terminal terms ("You've hit your
// session limit · resets 4:30pm (America/Los_Angeles)", "/login"). These put
// the ones a person can act on (a plan's limit, a sign-in) in the app's words,
// with when to come back.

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

const DAY_MS = 86_400_000;

/** Calendar days from one moment to another, in local time. */
function daysBetween(from: Date, to: Date) {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((end.getTime() - start.getTime()) / DAY_MS);
}

/** "at 4:30 PM", "tomorrow at 9:00 AM", "on Friday at 9:00 AM" or "on Dec 3 at 9:00 AM". */
export function whenItResets(at: Date, now = new Date(), locale?: string) {
  const time = at.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });
  const days = daysBetween(now, at);
  if (days <= 0) {
    return `at ${time}`;
  }
  if (days === 1) {
    return `tomorrow at ${time}`;
  }
  const date =
    days < 7
      ? at.toLocaleDateString(locale, { weekday: "long" })
      : at.toLocaleDateString(locale, { month: "short", day: "numeric" });
  return `on ${date} at ${time}`;
}

/** When a limit lifts, from a Unix time in seconds; null when unknown or already past. */
function resetPhrase(
  resetsAt: number | null | undefined,
  now: Date,
  locale?: string
) {
  return resetsAt && resetsAt * 1000 > now.getTime()
    ? whenItResets(new Date(resetsAt * 1000), now, locale)
    : null;
}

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
): string {
  const rejected = limit?.status === "rejected";
  if (CLAUDE_PLAN_LIMIT.test(detail) || (error === "rate_limit" && rejected)) {
    const legacy = Number(CLAUDE_LEGACY_RESET.exec(detail)?.groups?.at) || null;
    return planLimitReached(
      "Claude",
      resetPhrase(rejected ? limit.resetsAt : legacy, now, locale) ??
        CLAUDE_RESETS.exec(detail)?.groups?.when ??
        null
    );
  }
  if (error === "rate_limit" || error === "overloaded") {
    return "Claude is busy right now. Try again in a minute.";
  }
  if (error === "authentication_failed" || SIGNED_OUT_ERROR.test(detail)) {
    return CLAUDE_SIGNED_OUT;
  }
  return `Claude Code: ${detail}`;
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
): string {
  switch (error.codexErrorInfo) {
    case "usageLimitExceeded": {
      const said = CODEX_TRY_AGAIN.exec(error.message)?.groups?.when;
      return planLimitReached(
        "ChatGPT",
        resetPhrase(usedUpUntil(limits), now, locale) ??
          (said ? `at ${said}` : null)
      );
    }
    case "rateLimitExceeded":
    case "serverOverloaded":
      return "ChatGPT is busy right now. Try again in a minute.";
    case "unauthorized":
      return CODEX_SIGNED_OUT;
    default:
      return `Codex: ${error.message}`;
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
): string {
  // HTTP 402 is Copilot's "no premium requests left" (an allowance or a budget).
  if (errorType === "quota" || statusCode === 402) {
    return `Your GitHub Copilot plan is out of premium requests. They reset ${whenItResets(nextMonthStart(now), now, locale)}.`;
  }
  if (errorCode === "user_weekly_rate_limited") {
    return "GitHub Copilot's weekly rate limit is reached. Try again later, or pick another model in Settings → Models.";
  }
  if (errorType === "rate_limit" || statusCode === 429) {
    return "GitHub Copilot is busy right now. Try again in a minute.";
  }
  if (
    errorType === "authentication" ||
    remediation === "sign_in" ||
    statusCode === 401
  ) {
    return COPILOT_SIGNED_OUT;
  }
  if (
    errorType === "authorization" ||
    remediation === "switch_account" ||
    statusCode === 403
  ) {
    return COPILOT_NO_PLAN;
  }
  return `GitHub Copilot: ${message}`;
}
