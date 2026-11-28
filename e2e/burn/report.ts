import type { ModelCall, PartKind, Totals } from "./ledger";
import { breakdown, PART_KINDS, totalsOf } from "./ledger";

// Sums the ledger up per scenario and engine, and ranks where the tokens went.

export type ScenarioReport = {
  scenario: string;
  engine: string;
  totals: Totals;
  /** Calls and input tokens per bot, busiest first. */
  bots: { bot: string; calls: number; input: number; uncached: number }[];
  /** What the calls asked for: effort, thinking, output caps, and how many asked each way. */
  params: Record<string, Record<string, number>>;
  breakdown: ReturnType<typeof breakdown>;
};

const group = <T>(items: readonly T[], keyOf: (item: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
};

export function summarize(calls: readonly ModelCall[]): ScenarioReport[] {
  return [
    ...group(calls, (call) => `${call.scenario}\u0000${call.engine}`),
  ].map(([key, scenarioCalls]) => {
    const [scenario = "", engine = ""] = key.split("\u0000");
    const params: Record<string, Record<string, number>> = {};
    for (const call of scenarioCalls) {
      for (const [name, value] of Object.entries(call.params)) {
        const seen = params[name] ?? {};
        params[name] = seen;
        const label = value === null ? "unset" : String(value);
        seen[label] = (seen[label] ?? 0) + 1;
      }
    }
    return {
      scenario,
      engine,
      totals: totalsOf(scenarioCalls),
      bots: [...group(scenarioCalls, (call) => call.bot || "(helper)")]
        .map(([bot, botCalls]) => ({
          bot,
          calls: botCalls.length,
          input: botCalls.reduce((sum, call) => sum + call.input, 0),
          uncached: botCalls.reduce(
            (sum, call) => sum + call.input - call.cached - call.written,
            0
          ),
        }))
        .toSorted((a, b) => b.input - a.input),
      params,
      breakdown: breakdown(scenarioCalls),
    };
  });
}

const thousands = (n: number) => n.toLocaleString("en-US");
const row = (cells: (string | number)[]) =>
  `| ${cells.map((cell) => (typeof cell === "number" ? thousands(cell) : cell)).join(" | ")} |`;

/** The report as Markdown: totals per scenario and engine, then where every token went, biggest first. */
export function markdown(reports: readonly ScenarioReport[]) {
  const lines = [
    "| scenario | engine | calls | turns | helper calls | input tok | cached | cache writes | uncached | output tok | premium req |",
    "| --- | --- | --: | --: | --: | --: | --: | --: | --: | --: | --: |",
    ...reports.map(({ scenario, engine, totals }) =>
      row([
        scenario,
        engine,
        totals.calls,
        totals.turns,
        totals.helpers,
        totals.input,
        totals.cached,
        totals.written,
        totals.uncached,
        totals.output,
        totals.premium,
      ])
    ),
    "",
  ];
  for (const report of reports) {
    lines.push(
      `### ${report.scenario} on ${report.engine}`,
      "",
      "| where | cached tok | uncached tok | share of input |",
      "| --- | --: | --: | --: |",
      ...report.breakdown.map((part) =>
        row([
          PART_KINDS[part.kind as PartKind],
          part.cached,
          part.uncached,
          `${((100 * part.total) / Math.max(1, report.totals.input)).toFixed(1)}%`,
        ])
      ),
      "",
      `Bots: ${report.bots.map((bot) => `${bot.bot} ${bot.calls} calls, ${thousands(bot.input)} tok (${thousands(bot.uncached)} uncached)`).join("; ")}`,
      "",
      `Asked for: ${Object.entries(report.params)
        .map(
          ([name, values]) =>
            `${name} ${Object.entries(values)
              .map(([value, count]) => `${value}×${count}`)
              .join(", ")}`
        )
        .join("; ")}`,
      ""
    );
  }
  return lines.join("\n");
}
