import { describe, expect, test } from "bun:test";
import {
  CLAUDE_SIGNED_OUT,
  claudeFailure,
  codexFailure,
  whenItResets,
} from "@/agent/engines/failures";

// Local times, so the expectations hold in any time zone.
const now = new Date(2026, 10, 26, 13, 5);
const unix = (date: Date) => Math.floor(date.getTime() / 1000);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute);

describe("whenItResets", () => {
  test("says just the time today, and the day otherwise", () => {
    expect(whenItResets(at(26, 16, 30), now, "en-US")).toBe("at 4:30 PM");
    expect(whenItResets(at(27, 9), now, "en-US")).toBe("tomorrow at 9:00 AM");
    expect(whenItResets(at(29, 9), now, "en-US")).toBe("on Sunday at 9:00 AM");
    expect(whenItResets(new Date(2026, 11, 3, 9), now, "en-US")).toBe(
      "on Dec 3 at 9:00 AM"
    );
  });
});

describe("claudeFailure", () => {
  test("a used-up session limit says when the plan resets, from the rate limit event", () => {
    expect(
      claudeFailure(
        {
          detail:
            "You've hit your session limit · resets 4:30pm (Australia/Sydney)",
          error: "rate_limit",
          limit: {
            status: "rejected",
            rateLimitType: "five_hour",
            resetsAt: unix(at(26, 16, 30)),
            overageStatus: "rejected",
            overageDisabledReason: "org_level_disabled",
            isUsingOverage: false,
          },
        },
        now,
        "en-US"
      )
    ).toBe("Your Claude plan's limit is reached. It resets at 4:30 PM.");
  });

  test("a weekly limit that lifts later in the week names the day", () => {
    expect(
      claudeFailure(
        {
          detail: "You've hit your weekly limit · resets Dec 1, 9am",
          error: "rate_limit",
          limit: {
            status: "rejected",
            rateLimitType: "seven_day",
            resetsAt: unix(at(29, 9)),
          },
        },
        now,
        "en-US"
      )
    ).toBe(
      "Your Claude plan's limit is reached. It resets on Sunday at 9:00 AM."
    );
  });

  test("falls back to the reset Claude Code wrote when there was no event", () => {
    expect(
      claudeFailure(
        {
          detail:
            "You've hit your Opus limit · resets 4:30pm (Australia/Sydney) · /upgrade to keep using Claude Code",
        },
        now,
        "en-US"
      )
    ).toBe(
      "Your Claude plan's limit is reached. It resets 4:30pm (Australia/Sydney)."
    );
  });

  test("reads the Unix time older Claude Code versions sent", () => {
    expect(
      claudeFailure(
        { detail: `Claude AI usage limit reached|${unix(at(27, 9))}` },
        now,
        "en-US"
      )
    ).toBe(
      "Your Claude plan's limit is reached. It resets tomorrow at 9:00 AM."
    );
  });

  test("a reset already in the past isn't promised", () => {
    expect(
      claudeFailure(
        {
          detail: "You've hit your session limit",
          error: "rate_limit",
          limit: { status: "rejected", resetsAt: unix(at(26, 12)) },
        },
        now,
        "en-US"
      )
    ).toBe("Your Claude plan's limit is reached. Try again once it resets.");
  });

  test("an API rate limit while the plan still has room is a busy signal, not a plan limit", () => {
    expect(
      claudeFailure(
        {
          detail: "API Error: Request rejected (429) · Rate limited",
          error: "rate_limit",
          limit: { status: "allowed_warning", utilization: 0.92 },
        },
        now
      )
    ).toBe("Claude is busy right now. Try again in a minute.");
  });

  test("a signed-out Claude Code points at Settings", () => {
    expect(
      claudeFailure({ detail: "Not logged in · Please run /login" }, now)
    ).toBe(CLAUDE_SIGNED_OUT);
    expect(
      claudeFailure(
        {
          detail: "Invalid bearer token",
          error: "authentication_failed",
        },
        now
      )
    ).toBe(CLAUDE_SIGNED_OUT);
  });

  test("anything else keeps Claude Code's own words", () => {
    expect(claudeFailure({ detail: "error_max_turns" }, now)).toBe(
      "Claude Code: error_max_turns"
    );
  });
});

describe("codexFailure", () => {
  const usageLimit = {
    message:
      "You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 4:30 PM.",
    codexErrorInfo: "usageLimitExceeded",
    additionalDetails: null,
  };

  test("a used-up plan says when it resets, from the account's rate limits", () => {
    // Shaped like `account/rateLimits/read`'s `rateLimits`.
    const limits = {
      limitId: "codex",
      limitName: null,
      primary: {
        usedPercent: 100,
        windowDurationMins: 300,
        resetsAt: unix(at(26, 16, 30)),
      },
      secondary: {
        usedPercent: 64,
        windowDurationMins: 10_080,
        resetsAt: unix(at(30, 9)),
      },
      planType: "plus",
      rateLimitReachedType: "rate_limit_reached",
    };
    expect(codexFailure(usageLimit, limits, now, "en-US")).toBe(
      "Your ChatGPT plan's limit is reached. It resets at 4:30 PM."
    );
  });

  test("when both windows are used up, it resets once the later one does", () => {
    expect(
      codexFailure(
        usageLimit,
        {
          primary: { usedPercent: 100, resetsAt: unix(at(26, 16, 30)) },
          secondary: { usedPercent: 100, resetsAt: unix(at(27, 9)) },
        },
        now,
        "en-US"
      )
    ).toBe(
      "Your ChatGPT plan's limit is reached. It resets tomorrow at 9:00 AM."
    );
  });

  test("falls back to the time in Codex's message when the limits don't say", () => {
    expect(
      codexFailure(
        usageLimit,
        {
          primary: { usedPercent: 3, resetsAt: unix(at(30, 9)) },
          secondary: null,
        },
        now
      )
    ).toBe("Your ChatGPT plan's limit is reached. It resets at 4:30 PM.");
    expect(
      codexFailure(
        {
          message:
            "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 3, 2026 9:00 AM.",
          codexErrorInfo: "usageLimitExceeded",
        },
        null,
        now
      )
    ).toBe(
      "Your ChatGPT plan's limit is reached. It resets at Dec 3, 2026 9:00 AM."
    );
  });

  test("other failures a person can act on read plainly", () => {
    expect(
      codexFailure(
        {
          message: "exceeded retry limit",
          codexErrorInfo: "rateLimitExceeded",
        },
        null,
        now
      )
    ).toBe("ChatGPT is busy right now. Try again in a minute.");
    expect(
      codexFailure(
        { message: "401 Unauthorized", codexErrorInfo: "unauthorized" },
        null,
        now
      )
    ).toContain("Sign in again from Settings → Models");
  });

  test("anything else keeps Codex's own words, including HTTP failures", () => {
    expect(
      codexFailure(
        {
          message: "stream disconnected before completion",
          codexErrorInfo: {
            responseStreamDisconnected: { httpStatusCode: 502 },
          },
        },
        null,
        now
      )
    ).toBe("Codex: stream disconnected before completion");
  });
});
