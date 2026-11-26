import { describe, expect, test } from "bun:test";
import {
  failedEverywhere,
  handOffLine,
  isSittingOut,
  modelsToTry,
  sitOut,
  turnModels,
} from "@/agent/engines/fallback";
import type { Settings } from "@/shared/types";
import { DEFAULT_SETTINGS } from "@/store";

const MINUTE = 60_000;
// Local times, so the expectations hold in any time zone.
const now = new Date(2026, 10, 26, 13, 5);
const at = (hour: number, minute = 0) =>
  new Date(2026, 10, 26, hour, minute).getTime();

const team: Settings = {
  ...DEFAULT_SETTINGS,
  provider: "claude",
  fallback: ["codex", "copilot"],
  claude: { model: "sonnet", effort: "high" },
  codex: { model: "gpt-fake" },
  copilot: { model: "" },
};

describe("turnModels", () => {
  test("a team bot tries the team's order, each on the team's model for it", () => {
    expect(turnModels(team)).toEqual([
      { provider: "claude", model: "sonnet", effort: "high" },
      { provider: "codex", model: "gpt-fake" },
      { provider: "copilot", model: "" },
    ]);
  });

  test("a bot pinned to a provider in the order keeps its model, then falls back to the others", () => {
    const chief = { model: { provider: "codex", model: "gpt-big" } } as const;
    expect(turnModels(team, chief)).toEqual([
      { provider: "codex", model: "gpt-big" },
      { provider: "claude", model: "sonnet", effort: "high" },
      { provider: "copilot", model: "" },
    ]);
  });

  test("a bot pinned outside the order stays on its provider", () => {
    const local = { model: { provider: "gateway", model: "llama" } } as const;
    expect(turnModels(team, local)).toEqual([
      { provider: "gateway", model: "llama" },
    ]);
  });

  test("without a fallback order, turns stay on the team's provider", () => {
    expect(turnModels({ ...team, fallback: [] })).toHaveLength(1);
    // The default listed again in its own fallbacks isn't tried twice.
    expect(
      turnModels({ ...team, fallback: ["claude", "gateway"] }).map(
        (model) => model.provider
      )
    ).toEqual(["claude", "gateway"]);
  });
});

describe("sitting out", () => {
  test("a provider sits out until the reset it gave", () => {
    const out = sitOut("plan-limit", at(16, 30), now.getTime());
    expect(out).toEqual({
      refusal: "plan-limit",
      since: now.getTime(),
      until: at(16, 30),
      known: true,
    });
    expect(isSittingOut(out, at(13, 30))).toBe(true);
  });

  test("without a reset, a few minutes: a minute for a busy service", () => {
    expect(sitOut("plan-limit", null, now.getTime()).until).toBe(
      now.getTime() + 5 * MINUTE
    );
    expect(sitOut("busy", null, now.getTime())).toMatchObject({
      until: now.getTime() + MINUTE,
      known: false,
    });
    // A reset already past is no reset at all.
    expect(sitOut("signed-out", at(12), now.getTime()).known).toBe(false);
  });

  test("a far-off reset still gets another try every half hour", () => {
    const weekly = sitOut("plan-limit", at(23), now.getTime());
    expect(isSittingOut(weekly, now.getTime() + 29 * MINUTE)).toBe(true);
    expect(isSittingOut(weekly, now.getTime() + 31 * MINUTE)).toBe(false);
  });
});

describe("modelsToTry", () => {
  const models = turnModels(team);
  const claudeOut = { claude: sitOut("plan-limit", at(16, 30), at(13)) };

  test("skips providers sitting out, until they're back", () => {
    expect(
      modelsToTry(models, claudeOut, at(13, 10)).map((m) => m.provider)
    ).toEqual(["codex", "copilot"]);
    expect(
      modelsToTry(models, claudeOut, at(16, 31)).map((m) => m.provider)
    ).toEqual(["claude", "codex", "copilot"]);
  });

  test("when every provider is out, the turn tries its own anyway", () => {
    const allOut = {
      claude: sitOut("plan-limit", at(16, 30), at(13)),
      codex: sitOut("busy", null, at(13, 5)),
      copilot: sitOut("signed-out", null, at(13, 5)),
    };
    expect(modelsToTry(models, allOut, at(13, 5))).toEqual([
      { provider: "claude", model: "sonnet", effort: "high" },
    ]);
  });
});

describe("handOffLine", () => {
  const line = (
    ...[from, refusal, resetsAt, to]: [
      Parameters<typeof handOffLine>[0],
      Parameters<typeof sitOut>[0],
      number | null,
      Parameters<typeof handOffLine>[2],
    ]
  ) =>
    handOffLine(
      from,
      sitOut(refusal, resetsAt, now.getTime()),
      to,
      now,
      "en-US"
    );

  test("says why the usual provider is out, until when, and who took over", () => {
    expect(line("claude", "plan-limit", at(16, 30), "codex")).toBe(
      "Claude's plan limit is reached until 4:30 PM, so ChatGPT took this turn"
    );
    expect(line("codex", "plan-limit", null, "gateway")).toBe(
      "ChatGPT's plan limit is reached, so the AI gateway took this turn"
    );
    expect(
      line(
        "copilot",
        "plan-limit",
        new Date(2026, 10, 27, 9).getTime(),
        "claude"
      )
    ).toBe(
      "GitHub Copilot's plan limit is reached until tomorrow at 9:00 AM, so Claude took this turn"
    );
  });

  test("busy services and sign-ins read plainly", () => {
    expect(line("claude", "busy", null, "copilot")).toBe(
      "Claude is busy, so GitHub Copilot took this turn"
    );
    expect(line("claude", "signed-out", null, "codex")).toBe(
      "Claude Code isn't signed in, so ChatGPT took this turn"
    );
    expect(line("gateway", "busy", null, "claude")).toBe(
      "The AI gateway is rate limiting requests, so Claude took this turn"
    );
    expect(line("gateway", "signed-out", null, "claude")).toBe(
      "The AI gateway turned down its key, so Claude took this turn"
    );
  });
});

test("when no provider takes a turn, the chat hears each one's reason", () => {
  expect(
    failedEverywhere([
      { provider: "claude", message: "Your Claude plan's limit is reached." },
      { provider: "gateway", message: "The AI gateway is rate limiting." },
    ])
  ).toBe(
    "Your Claude plan's limit is reached. The AI gateway couldn't take it either: The AI gateway is rate limiting."
  );
});
