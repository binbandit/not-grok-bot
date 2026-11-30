import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { EngineId, Totals } from "./burn/ledger";
import { createLedger, totalsOf } from "./burn/ledger";
import type { BurnMock } from "./burn/mock-models";
import { startBurnMock } from "./burn/mock-models";
import { launchRig } from "./burn/rig";
import type { ScenarioId } from "./burn/scenarios";
import { SCENARIOS } from "./burn/scenarios";

// Token burn can't creep back unnoticed. The bench's scenarios run here on
// the mock gateway and the fake Claude, Codex and Copilot (the real CLIs'
// own overhead is the bench's job, `bun run bench:tokens`), and each must stay
// within its budget: model calls, input tokens, the input no cache could
// serve, and Copilot's premium requests. Budgets sit about 10% above what
// each takes today. A change that needs more has to say why in review and
// raise the number here; a change that needs less should lower it.
//
// NGB_BUDGET_OUT=<file> writes what each run took, to set budgets from.

type Budget = Pick<Totals, "calls" | "input" | "uncached" | "premium">;

// Routines run on the gateway alone: when a routine wakes is the app's
// doing, the same on every engine. Claude's fake can't run tools, so it
// plays the scenarios that are all words.
const BUDGETS: Partial<Record<`${ScenarioId}/${EngineId}`, Budget>> = {
  "chat/gateway": { calls: 11, input: 35_800, uncached: 4800, premium: 0 },
  "task/gateway": { calls: 11, input: 42_700, uncached: 9700, premium: 0 },
  "chief/gateway": { calls: 37, input: 137_700, uncached: 30_500, premium: 0 },
  "routines/gateway": {
    calls: 18,
    input: 55_000,
    uncached: 22_100,
    premium: 0,
  },
  "group/gateway": { calls: 6, input: 15_800, uncached: 6000, premium: 0 },
  "browser/gateway": { calls: 6, input: 16_600, uncached: 3900, premium: 0 },
  "chat/codex": { calls: 11, input: 36_300, uncached: 4900, premium: 0 },
  "task/codex": { calls: 13, input: 45_900, uncached: 9700, premium: 0 },
  "chief/codex": { calls: 41, input: 150_700, uncached: 28_100, premium: 0 },
  "group/codex": { calls: 6, input: 16_400, uncached: 10_000, premium: 0 },
  "browser/codex": { calls: 6, input: 16_900, uncached: 3600, premium: 0 },
  "chat/copilot": { calls: 11, input: 41_800, uncached: 41_800, premium: 11 },
  "task/copilot": { calls: 11, input: 47_800, uncached: 47_800, premium: 4 },
  "chief/copilot": { calls: 37, input: 155_400, uncached: 155_400, premium: 9 },
  "group/copilot": { calls: 6, input: 18_600, uncached: 18_600, premium: 6 },
  "browser/copilot": { calls: 6, input: 19_100, uncached: 19_100, premium: 2 },
  "chat/claude": { calls: 11, input: 16_400, uncached: 1100, premium: 0 },
  "group/claude": { calls: 6, input: 5700, uncached: 2100, premium: 0 },
};

const ledger = createLedger();
const state: { mock?: BurnMock } = {};
const measured: Record<string, Totals> = {};

test.beforeAll(async () => {
  state.mock = await startBurnMock(ledger);
});

test.afterAll(() => {
  state.mock?.close();
  if (process.env.NGB_BUDGET_OUT) {
    writeFileSync(
      process.env.NGB_BUDGET_OUT,
      JSON.stringify(measured, null, 2)
    );
  }
});

const runs = Object.keys(BUDGETS) as (keyof typeof BUDGETS)[];

for (const run of runs) {
  test(`${run.replace("/", " on ")} stays within its token budget`, async () => {
    test.setTimeout(4 * 60_000);
    const [scenario, engine] = run.split("/") as [ScenarioId, EngineId];
    const budget = BUDGETS[run];
    const { mock } = state;
    if (!(budget && mock)) {
      throw new Error("Nothing to measure against.");
    }
    const rig = await launchRig(engine, ledger, mock, { real: false });
    try {
      await SCENARIOS[scenario](rig);
    } finally {
      rig.collect();
      await rig.close();
    }
    const calls = ledger.calls.filter(
      (call) => call.scenario === scenario && call.engine === engine
    );
    const took = totalsOf(calls);
    measured[run] = took;
    expect({
      calls: took.calls,
      input: took.input,
      uncached: took.uncached,
      premium: took.premium,
    }).toEqual({
      calls: Math.min(took.calls, budget.calls),
      input: Math.min(took.input, budget.input),
      uncached: Math.min(took.uncached, budget.uncached),
      premium: Math.min(took.premium, budget.premium),
    });
    if (engine === "claude") {
      // Claude Code never spends a call naming the turn's session.
      expect(calls.every((call) => call.params.titles === "off")).toBe(true);
    }
  });
}
