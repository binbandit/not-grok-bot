import { describe, expect, test } from "bun:test";
import { APICallError, RetryError } from "ai";
import { describeError } from "@/errors";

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
