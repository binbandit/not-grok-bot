import { APICallError, RetryError } from "ai";

const RATE_LIMITED = "The AI gateway is rate limiting requests.";

/** The provider's own message in a JSON error body (`{ error: { message } }` or `{ error: "…" }`). */
function providerMessage(body: string | undefined) {
  if (!body) {
    return null;
  }
  try {
    const { error } = JSON.parse(body) as {
      error?: { message?: string; code?: string } | string;
    };
    return typeof error === "string"
      ? { message: error, code: undefined }
      : { message: error?.message, code: error?.code };
  } catch {
    // Not JSON.
    return null;
  }
}

/** Gateway errors bury the useful part; surface the provider's message when there is one. */
export function describeError(error: unknown): string {
  // The AI SDK retries a while before it gives up; the last attempt says what went wrong.
  const failure = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(failure)) {
    const said = providerMessage(failure.responseBody);
    if (failure.statusCode === 429 && said?.code !== "insufficient_quota") {
      return said?.message
        ? `${RATE_LIMITED} Try again in a minute. It said: “${said.message}”`
        : `${RATE_LIMITED} Try again in a minute.`;
    }
    if (said?.message) {
      return said.message;
    }
  }
  const { message } = (failure ?? {}) as { message?: unknown };
  return typeof message === "string" && message ? message : String(failure);
}
