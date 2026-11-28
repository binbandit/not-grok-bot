import { APICallError, RetryError } from "ai";
import { MASK, redact } from "@/redact";

const RATE_LIMITED = "The AI gateway is rate limiting requests.";
/** How the AI SDK words a request that never got an answer: refused, no such host, offline. */
const CANNOT_CONNECT = "Cannot connect to API:";
const UNREACHABLE =
  "Couldn't reach the AI gateway. Check its base URL, that it's running, and that this Mac is online.";
/** Enough of a failure to say what went wrong; a provider's message can quote a whole request. */
const SAID_CHARS = 500;
const LOGGED_CHARS = 200;
const ERROR_CODE = /^[\w.-]{1,64}$/u;

/** The provider's own message in a JSON error body (`{ error: { message } }` or `{ error: "…" }`). */
function providerMessage(body: string | undefined) {
  if (!body) {
    return null;
  }
  try {
    const { error } = JSON.parse(body) as {
      error?: { message?: string; code?: unknown } | string;
    };
    return typeof error === "string"
      ? { message: error, code: undefined }
      : { message: error?.message, code: error?.code };
  } catch {
    // Not JSON.
    return null;
  }
}

/** Masked, then cut short (in that order, so no token is cut into a shape that escapes the mask). */
const concise = (text: string, limit: number) => {
  const masked = redact(text);
  return masked.length > limit ? `${masked.slice(0, limit - 1)}…` : masked;
};

/** What went wrong, in the provider's words when it gave any. */
function said(error: unknown): string {
  // The AI SDK retries a while before it gives up; the last attempt says what went wrong.
  const failure = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(failure)) {
    if (
      failure.statusCode === undefined &&
      failure.message.startsWith(CANNOT_CONNECT)
    ) {
      const cause = failure.message.slice(CANNOT_CONNECT.length).trim();
      return cause ? `${UNREACHABLE} It said: “${cause}”` : UNREACHABLE;
    }
    const provider = providerMessage(failure.responseBody);
    if (failure.statusCode === 429 && provider?.code !== "insufficient_quota") {
      return provider?.message
        ? `${RATE_LIMITED} Try again in a minute. It said: “${provider.message}”`
        : `${RATE_LIMITED} Try again in a minute.`;
    }
    if (provider?.message) {
      return provider.message;
    }
  }
  const { message } = (failure ?? {}) as { message?: unknown };
  return typeof message === "string" && message ? message : String(failure);
}

/**
 * Gateway errors bury the useful part; this surfaces the provider's message
 * when there is one, with credentials masked and kept short for the chat.
 */
export const describeError = (error: unknown) =>
  concise(said(error), SAID_CHARS);

/**
 * The error, or one saying the same with `secret` masked when the provider
 * quoted it back (a key has no shape to find it by). The original stays its cause.
 */
export function withoutSecret(error: unknown, secret: string): unknown {
  const text = said(error);
  return secret && text.includes(secret)
    ? new Error(text.replaceAll(secret, MASK), { cause: error })
    : error;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

/**
 * What the log keeps of a failure. A provider's HTTP error is its status, host
 * and error code, never its body, which can quote the request or a key. Anything
 * else is its kind and first line, masked and short.
 */
export function failureSummary(error: unknown): string {
  const outer =
    error instanceof Error &&
    (RetryError.isInstance(error.cause) || APICallError.isInstance(error.cause))
      ? error.cause
      : error;
  const retried = RetryError.isInstance(outer) ? outer : null;
  const failure = retried ? retried.lastError : outer;
  if (APICallError.isInstance(failure)) {
    const { code } = providerMessage(failure.responseBody) ?? {};
    const host = hostOf(failure.url);
    return [
      `HTTP ${failure.statusCode ?? "error"}`,
      host ? `from ${host}` : "",
      typeof code === "string" && ERROR_CODE.test(code) ? `(${code})` : "",
      retried ? `after ${retried.errors.length} tries` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (failure instanceof Error) {
    const [first = ""] = failure.message.split("\n");
    return `${failure.name}: ${concise(first, LOGGED_CHARS)}`;
  }
  return concise(String(failure), LOGGED_CHARS);
}
