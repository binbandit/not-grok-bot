import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "@playwright/test";
import type { EngineId, ModelCall } from "./burn/ledger";
import { createLedger } from "./burn/ledger";
import type { BurnMock } from "./burn/mock-models";
import { startBurnMock } from "./burn/mock-models";
import { markdown, summarize } from "./burn/report";
import { claudeUpstream, launchRig } from "./burn/rig";
import type { ScenarioId } from "./burn/scenarios";
import { SCENARIOS } from "./burn/scenarios";

// The token burn bench (`bun run bench:tokens`): the scenarios through the
// real engines (the real claude and codex CLIs against local mock APIs, the AI
// SDK against a mock gateway, the fake Copilot), with every model call counted.
// It writes bench-results/token-burn.{md,json}, and each run's calls in runs/.
//
//   BURN_ENGINES=claude,codex     only these engines (default: all four)
//   BURN_SCENARIOS=chat,task      only these scenarios (default: all six)
//   BURN_CLAUDE=real              Claude through this Mac's own Claude Code
//                                 endpoint (~/.claude/settings.json), with the
//                                 real model and its real usage. Costs real tokens.
//   BURN_OUT=<folder>             where the report goes

const ENGINES: EngineId[] = ["gateway", "claude", "codex", "copilot"];
const pick = <T extends string>(
  all: readonly T[],
  value: string | undefined
) => (value ? all.filter((one) => value.split(",").includes(one)) : [...all]);
const engines = pick(ENGINES, process.env.BURN_ENGINES);
const scenarios = pick(
  Object.keys(SCENARIOS) as ScenarioId[],
  process.env.BURN_SCENARIOS
);
const out = process.env.BURN_OUT ?? join(process.cwd(), "bench-results");

const ledger = createLedger();
const state: { mock?: BurnMock } = {};
const mockOf = () => {
  if (!state.mock) {
    throw new Error("The mock isn't running.");
  }
  return state.mock;
};

test.beforeAll(async () => {
  state.mock = await startBurnMock(
    ledger,
    process.env.BURN_CLAUDE === "real" ? claudeUpstream() : undefined
  );
});

// Playwright starts a new worker after a failed test, which would lose
// what the ledger held, so each test saves its own calls and the report sums
// up every saved run in the folder (delete it to start over).
const runs = join(out, "runs");

test.afterAll(() => {
  state.mock?.close();
  const calls = (existsSync(runs) ? readdirSync(runs) : []).flatMap(
    (file) => JSON.parse(readFileSync(join(runs, file), "utf8")) as ModelCall[]
  );
  const reports = summarize(calls);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "token-burn.md"), markdown(reports));
  writeFileSync(
    join(out, "token-burn.json"),
    JSON.stringify({ reports, calls }, null, 2)
  );
});

for (const engine of engines) {
  for (const scenario of scenarios) {
    test(`${scenario} on ${engine}`, async () => {
      test.setTimeout(10 * 60_000);
      const rig = await launchRig(engine, ledger, mockOf());
      try {
        await SCENARIOS[scenario](rig);
      } catch (error) {
        // What the window showed when it got stuck, to see why.
        await rig.page
          .screenshot({
            path: join(out, "failures", `${scenario}-${engine}.png`),
          })
          .catch(() => undefined);
        throw error;
      } finally {
        rig.collect();
        await rig.close();
        mkdirSync(runs, { recursive: true });
        writeFileSync(
          join(runs, `${scenario}-${engine}.json`),
          JSON.stringify(
            ledger.calls.filter(
              (call) => call.scenario === scenario && call.engine === engine
            )
          )
        );
      }
    });
  }
}
