import { describe, expect, test } from "bun:test";
import { APICallError, RetryError } from "ai";
import { describeError, failureSummary, withoutSecret } from "@/errors";

const apiError = (statusCode: number, responseBody: string) =>
  new APICallError({
    message: statusCode === 429 ? "Too Many Requests" : "Bad Request",
    url: "https://openrouter.ai/api/v1/chat/completions",
    requestBodyValues: {},
    statusCode,
    responseBody,
    isRetryable: statusCode === 429,
  });

/** What streamText throws once its retries run out. */
const retried = (error: APICallError) =>
  new RetryError({
    message: `Failed after 3 attempts. Last error: ${error.message}`,
    reason: "maxRetriesExceeded",
    errors: [error, error, error],
  });

describe("describeError", () => {
  test("a gateway that can't be reached says what to check, not the SDK's words", () => {
    const refused = new APICallError({
      message: "Cannot connect to API: connect ECONNREFUSED 127.0.0.1:9",
      url: "http://127.0.0.1:9/v1/chat/completions",
      requestBodyValues: {},
      isRetryable: true,
    });
    expect(describeError(retried(refused))).toBe(
      "Couldn't reach the AI gateway. Check its base URL, that it's running, and that this Mac is online. It said: “connect ECONNREFUSED 127.0.0.1:9”"
    );
  });

  test("a gateway 429 reads as a rate limit, with what the gateway said", () => {
    const error = apiError(
      429,
      JSON.stringify({
        error: {
          message: "Rate limit exceeded: free-models-per-min.",
          code: 429,
        },
      })
    );
    expect(describeError(retried(error))).toBe(
      "The AI gateway is rate limiting requests. Try again in a minute. It said: “Rate limit exceeded: free-models-per-min.”"
    );
    expect(describeError(apiError(429, "Too Many Requests"))).toBe(
      "The AI gateway is rate limiting requests. Try again in a minute."
    );
  });

  test("a 429 for a used-up quota isn't a rate limit, so the provider's words stand", () => {
    const error = apiError(
      429,
      JSON.stringify({
        error: {
          message:
            "You exceeded your current quota, please check your plan and billing details.",
          type: "insufficient_quota",
          code: "insufficient_quota",
        },
      })
    );
    expect(describeError(retried(error))).toBe(
      "You exceeded your current quota, please check your plan and billing details."
    );
  });

  test("other gateway errors surface the provider's message", () => {
    expect(
      describeError(
        apiError(400, JSON.stringify({ error: "model `nope` does not exist" }))
      )
    ).toBe("model `nope` does not exist");
    expect(describeError(new Error("fetch failed"))).toBe("fetch failed");
  });
});

describe("keeping what providers say safe", () => {
  // Built from parts, so the fixture never looks like a real credential to a scanner.
  const key = ["sk", "-proj-", "4fJ9xK2mQ8vR7tY1wZ3nB6cD"].join("");

  test("a credential the provider quotes is masked, and a long message is cut short", () => {
    const echoed = apiError(
      400,
      JSON.stringify({ error: { message: `Bad request with key ${key}` } })
    );
    expect(describeError(echoed)).toBe("Bad request with key [redacted]");
    const long = describeError(new Error("x".repeat(2000)));
    expect(long).toHaveLength(500);
    expect(long.endsWith("…")).toBe(true);
  });

  test("a key with no shape is masked by name when the provider quotes it", () => {
    const opaque = "opaque-7Qz9Lm2Vx";
    const error = retried(
      apiError(
        401,
        JSON.stringify({
          error: { message: `Key ${opaque} isn't valid here.` },
        })
      )
    );
    const safe = withoutSecret(error, opaque);
    expect(describeError(safe)).toBe("Key [redacted] isn't valid here.");
    // Unquoted, the error is left as it was.
    expect(withoutSecret(error, "something-else")).toBe(error);
    // The log still knows what kind of failure it was.
    expect(failureSummary(safe)).toBe(
      "HTTP 401 from openrouter.ai after 3 tries"
    );
  });

  test("the log keeps a provider error's status and code, never its words", () => {
    const quota = apiError(
      429,
      JSON.stringify({
        error: {
          message: "Your prompt about payroll…",
          code: "insufficient_quota",
        },
      })
    );
    expect(failureSummary(quota)).toBe(
      "HTTP 429 from openrouter.ai (insufficient_quota)"
    );
    expect(
      failureSummary(new Error(`Claude said no\nwith ${key} on line two`))
    ).toBe("Error: Claude said no");
  });
});
