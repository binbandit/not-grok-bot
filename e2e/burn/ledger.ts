import { createHash } from "node:crypto";

// Every model call a scenario makes, with where its tokens went. The mocks
// can't tokenize, so a token is 4 bytes of what the provider gets, the same
// estimate everywhere, which keeps engines and runs comparable. Caching
// follows each provider's published rules (see `anthropicCache` and
// `prefixCache`), on a virtual clock the scenarios move on between turns, so
// a routine that wakes every hour reads nothing back from a 5-minute cache.

export const BYTES_PER_TOKEN = 4;
export const tokensOf = (bytes: number) => Math.ceil(bytes / BYTES_PER_TOKEN);

/** Who put a stretch of the prompt there. */
export const PART_KINDS = {
  "app-system": "The bot's system prompt (instructions, memories, rules)",
  "app-tools": "The bot's tool definitions",
  "app-transcript": "The chat as the bot reads it, with the app's notes",
  loop: "This turn's tool calls and results so far",
  "cli-system": "The CLI's own system prompt",
  "cli-tools": "The CLI's own tools",
  "cli-context": "The CLI's own context (environment, permissions, reminders)",
} as const;
export type PartKind = keyof typeof PART_KINDS;
export type Part = { kind: PartKind; bytes: number };

export type EngineId = "gateway" | "claude" | "codex" | "copilot";

export type ModelCall = {
  scenario: string;
  engine: EngineId;
  /** The bot making the call, from its system prompt ("You are CI Watcher, …"). */
  bot: string;
  model: string;
  /** "turn" opens a bot turn, "step" follows a tool call, "helper" isn't the bot's (a CLI's session title, say). */
  kind: "turn" | "step" | "helper";
  /** The prompt in order, so the cached prefix can be laid over it. */
  parts: Part[];
  /** Input tokens: all of them, those read from cache, and those written to it (Anthropic). */
  input: number;
  cached: number;
  written: number;
  output: number;
  /** What the call asked for: effort, output cap, thinking, reasoning summaries. */
  params: Record<string, string | number | null>;
  /** Copilot bills a premium request per prompt sent, whatever it holds. */
  premium?: number;
  /** Usage the provider reported, when the call reached a real one. */
  real?: boolean;
};

/** One block of an Anthropic request, in order: tools, system, then message content. */
export type AnthropicBlock = { part: Part; marked: boolean; key: string };

/** Anthropic: cache entries are written at each marked block and live 5 minutes. */
const ANTHROPIC_TTL_MS = 5 * 60_000;
/** How far back from a marked block Anthropic looks for an earlier entry. */
const LOOKBACK_BLOCKS = 20;
/** Shorter prefixes aren't cached at all (Opus and Sonnet). */
const ANTHROPIC_MIN_TOKENS = 1024;
/** OpenAI: automatic prefix caching for prompts of 1024 tokens or more, in steps of 128, kept 5 to 10 minutes idle. */
const OPENAI_TTL_MS = 10 * 60_000;
const OPENAI_MIN_TOKENS = 1024;
const OPENAI_STEP_TOKENS = 128;

const hash = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Anthropic's rules: reads the longest marked-and-written prefix within the lookback, writes at every mark. */
function anthropicCache() {
  const entries = new Map<string, number>();
  return (model: string, blocks: AnthropicBlock[], now: number) => {
    const prefixes: string[] = [];
    const ends: number[] = [];
    let running = model;
    let bytes = 0;
    for (const block of blocks) {
      running = hash(running + block.key);
      bytes += block.part.bytes;
      prefixes.push(running);
      ends.push(bytes);
    }
    const marks = blocks.flatMap((block, i) => (block.marked ? [i] : []));
    let read = 0;
    for (const mark of marks) {
      for (let i = mark; i >= Math.max(0, mark - LOOKBACK_BLOCKS); i--) {
        const prefix = prefixes[i] ?? "";
        const expires = entries.get(prefix) ?? 0;
        if (expires > now) {
          read = Math.max(read, ends[i] ?? 0);
          break;
        }
      }
    }
    let written = 0;
    for (const mark of marks) {
      const end = ends[mark] ?? 0;
      if (tokensOf(end) >= ANTHROPIC_MIN_TOKENS) {
        entries.set(prefixes[mark] ?? "", now + ANTHROPIC_TTL_MS);
        written = Math.max(written, end - read);
      }
    }
    // A hit refreshes the entry it read.
    for (const [i, prefix] of prefixes.entries()) {
      if ((ends[i] ?? 0) === read && entries.has(prefix)) {
        entries.set(prefix, now + ANTHROPIC_TTL_MS);
      }
    }
    return { cachedBytes: read, writtenBytes: Math.max(0, written) };
  };
}

/** OpenAI's rules: the longest prefix shared with an earlier prompt on the same cache key, while it's warm. */
function prefixCache() {
  const seen = new Map<string, { text: string; at: number }[]>();
  return (key: string, text: string, now: number) => {
    const earlier = (seen.get(key) ?? []).filter(
      (prompt) => now - prompt.at < OPENAI_TTL_MS
    );
    let shared = 0;
    for (const prompt of earlier) {
      const limit = Math.min(prompt.text.length, text.length);
      let i = 0;
      while (i < limit && prompt.text.charCodeAt(i) === text.charCodeAt(i)) {
        i++;
      }
      shared = Math.max(shared, i);
    }
    // Only the newest few matter, and they hold the rest's prefixes.
    seen.set(key, [...earlier.slice(-7), { text, at: now }]);
    const tokens = tokensOf(Buffer.byteLength(text.slice(0, shared)));
    const cached =
      tokens < OPENAI_MIN_TOKENS
        ? 0
        : OPENAI_MIN_TOKENS +
          Math.floor((tokens - OPENAI_MIN_TOKENS) / OPENAI_STEP_TOKENS) *
            OPENAI_STEP_TOKENS;
    return { cachedBytes: cached * BYTES_PER_TOKEN };
  };
}

export type Ledger = ReturnType<typeof createLedger>;

export function createLedger() {
  const calls: ModelCall[] = [];
  let scenario = "";
  let engine: EngineId = "gateway";
  let clock = 0;
  const anthropic = new Map<string, ReturnType<typeof anthropicCache>>();
  const openai = new Map<string, ReturnType<typeof prefixCache>>();
  const sim = <T>(map: Map<string, T>, make: () => T) => {
    const key = `${scenario}:${engine}`;
    const found = map.get(key) ?? make();
    map.set(key, found);
    return found;
  };
  const total = (parts: Part[]) =>
    parts.reduce((sum, part) => sum + part.bytes, 0);

  return {
    calls,
    /** Starts counting a scenario on an engine; caches start cold. */
    begin(name: string, on: EngineId) {
      scenario = name;
      engine = on;
    },
    /** Moves the virtual clock on, as between turns minutes apart. */
    advance(minutes: number) {
      clock += minutes * 60_000;
    },
    get active() {
      return scenario;
    },

    /** An Anthropic Messages request, cached by its marks. Returns the usage to report back. */
    anthropic(
      call: Omit<
        ModelCall,
        "scenario" | "engine" | "parts" | "input" | "cached" | "written"
      >,
      blocks: AnthropicBlock[],
      real?: { input: number; cached: number; written: number }
    ) {
      const parts = blocks.map((block) => block.part);
      const cache = sim(anthropic, anthropicCache)(call.model, blocks, clock);
      const input = real
        ? real.input + real.cached + real.written
        : tokensOf(total(parts));
      const cached = real ? real.cached : tokensOf(cache.cachedBytes);
      // What's left after the cache read and write, so the three add up.
      const fresh = tokensOf(
        total(parts) - cache.cachedBytes - cache.writtenBytes
      );
      const recorded: ModelCall = {
        ...call,
        scenario,
        engine,
        parts,
        input,
        cached,
        written: real ? real.written : Math.max(0, input - cached - fresh),
        real: Boolean(real),
      };
      if (scenario) {
        calls.push(recorded);
      }
      return recorded;
    },

    /** An OpenAI-style request (Chat Completions or Responses), cached by shared prefix. */
    prefixed(
      call: Omit<
        ModelCall,
        "scenario" | "engine" | "parts" | "input" | "cached" | "written"
      >,
      pieces: { part: PartKind; text: string }[],
      cacheKey: string
    ) {
      const parts = pieces.map((piece) => ({
        kind: piece.part,
        bytes: Buffer.byteLength(piece.text),
      }));
      const text = pieces.map((piece) => piece.text).join("");
      const cache = sim(openai, prefixCache)(
        `${call.model}:${cacheKey}`,
        text,
        clock
      );
      const recorded: ModelCall = {
        ...call,
        scenario,
        engine,
        parts,
        input: tokensOf(total(parts)),
        cached: tokensOf(cache.cachedBytes),
        written: 0,
      };
      if (scenario) {
        calls.push(recorded);
      }
      return recorded;
    },

    /** A call whose caching nobody can see (Copilot's). */
    opaque(
      call: Omit<
        ModelCall,
        "scenario" | "engine" | "input" | "cached" | "written"
      >
    ) {
      const recorded: ModelCall = {
        ...call,
        scenario,
        engine,
        input: tokensOf(total(call.parts)),
        cached: 0,
        written: 0,
      };
      if (scenario) {
        calls.push(recorded);
      }
      return recorded;
    },
  };
}

/** Lays a call's cached prefix over its parts: how much of each was read back, and how much was new. */
export function split(call: ModelCall) {
  let cachedLeft = call.cached * BYTES_PER_TOKEN;
  return call.parts.map((part) => {
    const cached = Math.min(part.bytes, cachedLeft);
    cachedLeft -= cached;
    return {
      kind: part.kind,
      cached: tokensOf(cached),
      uncached: tokensOf(part.bytes - cached),
    };
  });
}

export type Totals = {
  calls: number;
  turns: number;
  helpers: number;
  input: number;
  cached: number;
  written: number;
  uncached: number;
  output: number;
  premium: number;
};

export function totalsOf(calls: readonly ModelCall[]): Totals {
  const sum = (pick: (call: ModelCall) => number) =>
    calls.reduce((all, call) => all + pick(call), 0);
  return {
    calls: calls.length,
    turns: calls.filter((call) => call.kind === "turn").length,
    helpers: calls.filter((call) => call.kind === "helper").length,
    input: sum((call) => call.input),
    cached: sum((call) => call.cached),
    written: sum((call) => call.written),
    uncached: sum((call) => call.input - call.cached - call.written),
    output: sum((call) => call.output),
    premium: sum((call) => call.premium ?? 0),
  };
}

/** Where the input tokens went across calls, biggest first: each kind's cached and new tokens. */
export function breakdown(calls: readonly ModelCall[]) {
  const byKind = new Map<PartKind, { cached: number; uncached: number }>();
  for (const call of calls) {
    for (const part of split(call)) {
      const sum = byKind.get(part.kind) ?? { cached: 0, uncached: 0 };
      sum.cached += part.cached;
      sum.uncached += part.uncached;
      byKind.set(part.kind, sum);
    }
  }
  return [...byKind]
    .map(([kind, sum]) => ({ kind, ...sum, total: sum.cached + sum.uncached }))
    .toSorted((a, b) => b.total - a.total);
}
