import { describe, expect, test } from "bun:test";
import {
  backgroundHold,
  humanStepped,
  isBackgroundJob,
  nextDay,
  WAITED_NOTE,
  waitedMidway,
} from "@/agent/background-work";
import type { DayWork } from "@/agent/engines/plans";
import { describeHold } from "@/shared/background-work";
import type { SittingOut } from "@/shared/plans";
import type { Item, ProviderId, Settings } from "@/shared/types";
import { DEFAULT_SETTINGS } from "@/store";

const MINUTE = 60_000;
// Local times, so the expectations hold in any time zone.
const now = new Date(2026, 10, 27, 13, 5);
const at = (hour: number, minute = 0) =>
  new Date(2026, 10, 27, hour, minute).getTime();
const settings: Settings = {
  ...DEFAULT_SETTINGS,
  provider: "claude",
  fallback: ["codex"],
};

const limitUntil = (until: number, known = true): SittingOut => ({
  refusal: "plan-limit",
  since: now.getTime() - MINUTE,
  until,
  known,
});

/** A plans store with `turns` of background work today and these providers out. */
const plansWith = (
  turns: number,
  out: Partial<Record<ProviderId, SittingOut>> = {}
) => ({
  work: (): DayWork => ({
    day: "2026-11-27",
    background: { bot: turns },
    routines: {},
  }),
  sittingOut: () => out,
});

describe("isBackgroundJob", () => {
  test("routine runs and the team's own follow-ups are background work", () => {
    expect(isBackgroundJob({ kind: "routine" })).toBe(true);
    expect(isBackgroundJob({ kind: "wake" })).toBe(true);
  });

  test("whatever the human started or waits on is not", () => {
    expect(isBackgroundJob({ kind: "user" })).toBe(false);
    expect(isBackgroundJob({ kind: "mention" })).toBe(false);
    expect(isBackgroundJob({ kind: "intro" })).toBe(false);
  });

  test("a queued teammate's message is background only when the turn that sent it was", () => {
    expect(isBackgroundJob({ kind: "message", background: true })).toBe(true);
    expect(isBackgroundJob({ kind: "message", background: false })).toBe(false);
  });
});

describe("humanStepped", () => {
  const approval = (status: "allowed" | "denied" | "expired" | "pending") =>
    ({
      id: status,
      kind: "approval",
      conversationId: "dm:bot",
      botId: "bot",
      title: "run a command",
      detail: "git push",
      status,
      createdAt: at(13, 2),
    }) satisfies Item;

  test("an approval the human answered during the turn means they're watching it", () => {
    expect(humanStepped([approval("allowed")], "bot", at(13))).toBe(true);
    expect(humanStepped([approval("denied")], "bot", at(13))).toBe(true);
  });

  test("an unanswered, expired, earlier or someone else's approval doesn't", () => {
    expect(
      humanStepped([approval("pending"), approval("expired")], "bot", at(13))
    ).toBe(false);
    expect(humanStepped([approval("allowed")], "bot", at(13, 3))).toBe(false);
    expect(humanStepped([approval("allowed")], "other", at(13))).toBe(false);
  });
});

describe("backgroundHold", () => {
  const bot = { id: "bot" };

  test("nothing holds a bot whose plan is in and that has no cap", () => {
    expect(backgroundHold({ plans: plansWith(500), settings }, bot, now)).toBe(
      null
    );
  });

  test("its own plan sitting out holds it until that plan's next try", () => {
    const out = limitUntil(at(15, 10));
    expect(
      backgroundHold(
        { plans: plansWith(0, { claude: out }), settings },
        bot,
        now
      )
    ).toEqual({
      reason: "plan",
      provider: "claude",
      out,
      // A reset hours away still gets a try every half hour.
      retryAt: out.since + 30 * MINUTE,
    });
  });

  test("another plan sitting out, or one whose try came, doesn't", () => {
    const plans = plansWith(0, { codex: limitUntil(at(15)) });
    expect(backgroundHold({ plans, settings }, bot, now)).toBe(null);
    const passed = plansWith(0, { claude: limitUntil(at(13)) });
    expect(backgroundHold({ plans: passed, settings }, bot, now)).toBe(null);
  });

  test("a bot with a model of its own waits on that provider", () => {
    const pinned = { ...bot, model: { provider: "codex", model: "" } } as const;
    const plans = plansWith(0, { codex: limitUntil(at(15)) });
    expect(backgroundHold({ plans, settings }, pinned, now)?.reason).toBe(
      "plan"
    );
  });

  test("a used-up cap holds it until midnight, ahead of its plan", () => {
    const capped = { ...bot, backgroundCap: 50 };
    const plans = plansWith(50, { claude: limitUntil(at(15)) });
    expect(backgroundHold({ plans, settings }, capped, now)).toEqual({
      reason: "cap",
      cap: 50,
      retryAt: new Date(2026, 10, 28).getTime(),
    });
    expect(
      backgroundHold({ plans: plansWith(49), settings }, capped, now)
    ).toBe(null);
  });
});

test("the next day starts at local midnight", () => {
  expect(nextDay(new Date(2026, 10, 30, 23, 59))).toBe(
    new Date(2026, 11, 1).getTime()
  );
});

test("work its plan cut off partway says so once, however often it waits", () => {
  const job = {
    id: "job",
    botId: "bot",
    conversationId: "dm:bot",
    kind: "routine",
    trigger: null,
    hops: 0,
  } as const;
  const once = waitedMidway(job);
  expect(once.trigger).toBe(WAITED_NOTE);
  expect(waitedMidway(once)).toEqual(once);
});

describe("describeHold", () => {
  test("says which plan it waits for and until when", () => {
    expect(
      describeHold(
        {
          reason: "plan",
          provider: "claude",
          out: limitUntil(at(15, 10)),
          retryAt: at(13, 34),
        },
        now,
        "en-US"
      )
    ).toBe("Waits for your Claude plan to reset at 3:10 PM");
    expect(
      describeHold(
        {
          reason: "plan",
          provider: "gateway",
          out: limitUntil(at(13, 10), false),
          retryAt: at(13, 10),
        },
        now,
        "en-US"
      )
    ).toBe(
      "Waits for the AI gateway's quota to reset, trying again at 1:10 PM"
    );
  });

  test("says when a cap stopped it", () => {
    expect(
      describeHold({ reason: "cap", cap: 1, retryAt: at(24) }, now, "en-US")
    ).toBe("Stopped for today after 1 turn. It starts again tomorrow.");
  });
});
