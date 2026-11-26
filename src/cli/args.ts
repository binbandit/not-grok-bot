// What `ngb …` was asked to do. Flags may come before or after the words of a
// message; `--` ends the flags, for messages that start with a dash.

export type Command =
  | { command: "bots" | "status"; json: boolean }
  | {
      command: "ask";
      bot: string;
      words: string[];
      from: string | null;
      timeoutMs: number | null;
      json: boolean;
    }
  | {
      command: "tell";
      bot: string;
      words: string[];
      from: string | null;
      json: boolean;
    }
  | { command: "chat"; bot: string; limit: number; json: boolean }
  | { command: "mcp" | "help" | "version" };

const DURATION = /^(?<amount>\d+(?:\.\d+)?)(?<unit>ms|s|m|h)?$/u;
const DASHES = /^--?/u;
const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;
const DEFAULT_CHAT_LINES = 20;

/** "90" or "90s", "10m", "1h": how long to wait, in milliseconds. */
export function parseDuration(text: string): number | null {
  const match = DURATION.exec(text.trim());
  if (!match?.groups) {
    return null;
  }
  const { amount = "", unit = "s" } = match.groups;
  const ms = Math.round(Number(amount) * UNIT_MS[unit as keyof typeof UNIT_MS]);
  return ms > 0 ? ms : null;
}

/** Which flags each command takes, and whether they carry a value. */
const FLAGS = {
  bots: ["json"],
  status: ["json"],
  ask: ["json", "from", "timeout"],
  tell: ["json", "from"],
  chat: ["json", "limit"],
  mcp: [],
} as const;
type Name = keyof typeof FLAGS;
type Flag = (typeof FLAGS)[Name][number];
const TAKES_VALUE: readonly Flag[] = ["from", "timeout", "limit"];
const ALIASES: Record<string, Flag> = { n: "limit" };

const isName = (word: string): word is Name => Object.hasOwn(FLAGS, word);

type Split =
  | { error: string }
  | { help: true }
  | { words: string[]; flags: Map<Flag, string> };

/** Splits flags from words, checking each flag is one the command takes. */
function split(name: Name, rest: readonly string[]): Split {
  const words: string[] = [];
  const flags = new Map<Flag, string>();
  const allowed: readonly string[] = FLAGS[name];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] ?? "";
    if (word === "--") {
      words.push(...rest.slice(i + 1));
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      words.push(word);
      continue;
    }
    if (word === "-h" || word === "--help") {
      return { help: true };
    }
    // `--from=CI` carries its value after the first "=".
    const bare = word.replace(DASHES, "");
    const equals = bare.indexOf("=");
    const key = equals >= 0 ? bare.slice(0, equals) : bare;
    const inline = equals >= 0 ? bare.slice(equals + 1) : undefined;
    const flag = ALIASES[key] ?? key;
    if (!allowed.includes(flag)) {
      return { error: `ngb ${name} doesn't take ${word}. See ngb help.` };
    }
    const known = flag as Flag;
    if (!TAKES_VALUE.includes(known)) {
      flags.set(known, "true");
      continue;
    }
    const value = inline ?? rest[++i];
    if (value === undefined) {
      return { error: `${word} needs a value. See ngb help.` };
    }
    flags.set(known, value);
  }
  return { words, flags };
}

export function parseArgs(
  argv: readonly string[]
): Command | { error: string } {
  const [first, ...rest] = argv;
  if (
    first === undefined ||
    first === "help" ||
    first === "-h" ||
    first === "--help"
  ) {
    return { command: "help" };
  }
  if (first === "-v" || first === "--version" || first === "version") {
    return { command: "version" };
  }
  if (!isName(first)) {
    return { error: `ngb doesn't know "${first}". See ngb help.` };
  }
  const parsed = split(first, rest);
  if ("error" in parsed) {
    return parsed;
  }
  if ("help" in parsed) {
    return { command: "help" };
  }
  const { words, flags } = parsed;
  const json = flags.has("json");

  switch (first) {
    case "mcp":
      return words.length > 0
        ? { error: "ngb mcp takes no arguments." }
        : { command: "mcp" };
    case "bots":
    case "status":
      return words.length > 0
        ? { error: `ngb ${first} takes no arguments.` }
        : { command: first, json };
    case "chat": {
      const [bot, ...extra] = words;
      if (!bot || extra.length > 0) {
        return {
          error: "Say which bot: ngb chat <bot>. Quote names that have spaces.",
        };
      }
      const limitText = flags.get("limit");
      const limit =
        limitText === undefined ? DEFAULT_CHAT_LINES : Number(limitText);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        return { error: "--limit takes a whole number from 1 to 500." };
      }
      return { command: "chat", bot, limit, json };
    }
    case "ask":
    case "tell": {
      const [bot, ...message] = words;
      if (!bot) {
        return { error: `Say which bot: ngb ${first} <bot> [message].` };
      }
      const from = flags.get("from")?.trim() || null;
      if (first === "tell") {
        return { command: "tell", bot, words: message, from, json };
      }
      const timeoutText = flags.get("timeout");
      const timeoutMs =
        timeoutText === undefined ? null : parseDuration(timeoutText);
      if (timeoutText !== undefined && timeoutMs === null) {
        return {
          error: `--timeout takes a length of time like 90s, 10m or 1h, not "${timeoutText}".`,
        };
      }
      return { command: "ask", bot, words: message, from, timeoutMs, json };
    }
  }
}

/**
 * Where a message says it came from: `--from`, then NGB_FROM, then the CI
 * system it's running in, and otherwise the terminal.
 */
export function sourceOf(
  from: string | null,
  env: Readonly<Record<string, string | undefined>>
) {
  if (from) {
    return from;
  }
  if (env.NGB_FROM?.trim()) {
    return env.NGB_FROM.trim();
  }
  if (env.GITHUB_ACTIONS === "true") {
    return "GitHub Actions";
  }
  if (env.CI && env.CI !== "false" && env.CI !== "0") {
    return "CI";
  }
  return "the terminal";
}
