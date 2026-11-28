import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineId, Ledger } from "./ledger";
import { botOf } from "./mock-models";

// The fake Claude, Codex and Copilot log what their model would get on each
// call; this counts those calls in the ledger, from where `mark` left off, the
// way the mock server counts the real CLIs' requests. A fake knows nothing of
// what a real CLI adds of its own, so these numbers are the app's part only.

type Line = Record<string, unknown>;
const CACHE_MARK = /,"cache_control":\{[^}]*\}/u;

function lines(path: string): Line[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line);
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown) => (typeof value === "number" ? value : 0);

/** A step logged by the fake Codex or Copilot: the prompt cut into who put what there. */
const pieces = (line: Line) => [
  { part: "app-system" as const, text: `${text(line.system)}\n\n` },
  { part: "app-tools" as const, text: `${text(line.tools)}\n\n` },
  { part: "app-transcript" as const, text: text(line.history) },
  {
    part: "loop" as const,
    text: text(line.loop) ? `\n\n${text(line.loop)}` : "",
  },
];

export function fakeLogs(dataDir: string, model: string) {
  const paths = {
    codex: join(dataDir, "Codex", "model.jsonl"),
    copilot: join(dataDir, "Copilot", "model.jsonl"),
    claudePrompts: join(dataDir, "fake-claude", "prompts.jsonl"),
    claudeSessions: join(dataDir, "fake-claude", "initialize.jsonl"),
    claudeRuns: join(dataDir, "fake-claude", "calls.jsonl"),
  };
  /** Claude's turns: each a session of its own, with its system prompt, flags and one message. */
  const claudeTurns = () => {
    const sessions = lines(paths.claudeSessions).filter(
      (session) => JSON.stringify(session.systemPrompt) !== '[""]'
    );
    const runs = lines(paths.claudeRuns).filter((run) =>
      (run.args as string[]).includes("--include-partial-messages")
    );
    return lines(paths.claudePrompts).map((prompt, i) => ({
      prompt,
      session: sessions[i] ?? {},
      run: runs[i] ?? { args: [], env: [] },
    }));
  };
  let from = { codex: 0, copilot: 0, claude: 0 };

  return {
    /** Counts from here on. */
    mark() {
      from = {
        codex: lines(paths.codex).length,
        copilot: lines(paths.copilot).length,
        claude: claudeTurns().length,
      };
    },

    count(ledger: Ledger, engine: EngineId) {
      if (engine === "codex") {
        for (const line of lines(paths.codex).slice(from.codex)) {
          ledger.prefixed(
            {
              bot: botOf(text(line.system)),
              model,
              kind: number(line.step) === 0 ? "turn" : "step",
              output: number(line.output),
              params: {},
            },
            pieces(line),
            text(line.threadId)
          );
        }
      } else if (engine === "copilot") {
        for (const line of lines(paths.copilot).slice(from.copilot)) {
          ledger.opaque({
            bot: botOf(text(line.system)),
            model,
            kind: number(line.step) === 0 ? "turn" : "step",
            parts: pieces(line).map((piece) => ({
              kind: piece.part,
              bytes: Buffer.byteLength(piece.text),
            })),
            output: number(line.output),
            params: {},
            premium: number(line.premium),
          });
        }
      } else if (engine === "claude") {
        for (const { prompt, session, run } of claudeTurns().slice(
          from.claude
        )) {
          countClaude(ledger, model, prompt, session, run);
        }
      }
    },
  };
}

/** One Claude turn: the system prompt (Claude Code marks it), then the message's blocks with their own marks. */
function countClaude(
  ledger: Ledger,
  model: string,
  prompt: Line,
  session: Line,
  run: Line
) {
  const system = (session.systemPrompt as string[] | undefined)?.join("") ?? "";
  const message = (prompt.message ?? {}) as { content?: unknown };
  const content = Array.isArray(message.content) ? message.content : [];
  const args = (run.args as string[] | undefined) ?? [];
  const env = (run.env as string[] | undefined) ?? [];
  ledger.anthropic(
    {
      bot: botOf(system),
      model,
      kind: "turn",
      output: 0,
      params: {
        effort:
          args.find((arg) => arg.startsWith("--effort="))?.slice(9) ?? null,
        titles: env.includes("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")
          ? "off"
          : "on",
        outputCap: env.includes("CLAUDE_CODE_MAX_OUTPUT_TOKENS")
          ? "background"
          : "default",
      },
    },
    [
      {
        part: { kind: "app-system", bytes: Buffer.byteLength(system) },
        marked: true,
        key: system,
      },
      ...content.map((block: unknown) => {
        const key = JSON.stringify(block);
        return {
          part: {
            kind: "app-transcript" as const,
            bytes: Buffer.byteLength(key),
          },
          marked:
            typeof block === "object" &&
            block !== null &&
            "cache_control" in block,
          // A mark says where to cache, it isn't part of what's cached.
          key: key.replace(CACHE_MARK, ""),
        };
      }),
    ]
  );
}
