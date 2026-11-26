import { describe, expect, test } from "bun:test";
import type { UsageEntry } from "@/shared/plans";
import { dayKey, NO_USAGE, summarizeUsage, teamOrder } from "@/shared/plans";

const entry = (
  provider: UsageEntry["provider"],
  botId: string,
  projectId: string | null,
  counts: Partial<UsageEntry>
): UsageEntry => ({
  ...NO_USAGE,
  day: "2026-11-26",
  provider,
  botId,
  projectId,
  ...counts,
});

describe("summarizeUsage", () => {
  const today = [
    entry("claude", "chief", "web", { turns: 4, inputTokens: 9000 }),
    entry("codex", "chief", "web", { turns: 2, outputTokens: 300 }),
    entry("claude", "task-1", "web", { turns: 7, inputTokens: 1000 }),
    entry("copilot", "qa", null, { turns: 1, premiumRequests: 1.5 }),
    entry("claude", "qa", null, { turns: 1, inputTokens: 50 }),
  ];
  const summary = summarizeUsage(today);

  test("adds up the day", () => {
    expect(summary.total).toEqual({
      turns: 15,
      inputTokens: 10_050,
      outputTokens: 300,
      premiumRequests: 1.5,
    });
  });

  test("counts per provider, project and bot, busiest first", () => {
    expect(summary.providers.map(({ key, turns }) => [key, turns])).toEqual([
      ["claude", 12],
      ["codex", 2],
      ["copilot", 1],
    ]);
    expect(summary.projects.map(({ key, turns }) => [key, turns])).toEqual([
      ["web", 13],
      [null, 2],
    ]);
    expect(summary.bots.map(({ key, turns }) => [key, turns])).toEqual([
      ["task-1", 7],
      ["chief", 6],
      ["qa", 2],
    ]);
  });

  test("a quiet day adds up to nothing", () => {
    expect(summarizeUsage([]).total).toEqual(NO_USAGE);
  });
});

test("days are local calendar days", () => {
  expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  expect(dayKey(new Date(2026, 10, 26, 0, 1))).toBe("2026-11-26");
});

test("the team's order starts with its default and lists each provider once", () => {
  expect(
    teamOrder({ provider: "codex", fallback: ["claude", "codex"] })
  ).toEqual(["codex", "claude"]);
});
