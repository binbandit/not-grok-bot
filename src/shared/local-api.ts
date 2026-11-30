import { z } from "zod";

// The local API: how the `ngb` command line tool (and the MCP server it runs)
// reaches the app. Newline-delimited JSON over a Unix socket in the data
// folder, readable only by this user. Shared by the main process and the CLI.

export const SOCKET_NAME = "ngb.sock";

/** Long enough for a test log or a list of issues, short enough to send to a model every turn. */
export const MAX_MESSAGE_CHARS = 100_000;
/** The most an `ask` may wait: the turn carries on in the app either way. */
export const MAX_WAIT_MS = 24 * 60 * 60_000;

const botName = z.string().trim().min(1).max(200);

/** What each method takes, checked by the app before it acts. */
export const PARAMS = {
  bots: z.object({}),
  status: z.object({}),
  tell: z.object({
    bot: botName,
    text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
    /** Shown under the message, like "the terminal" or "Claude Code". */
    source: z.string().trim().min(1).max(60),
  }),
  ask: z.object({
    bot: botName,
    text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
    source: z.string().trim().min(1).max(60),
    /** Stop waiting (not working) after this long. No limit when absent. */
    timeoutMs: z.number().int().positive().max(MAX_WAIT_MS).optional(),
  }),
  chat: z.object({
    bot: botName,
    limit: z.number().int().positive().max(500).default(20),
  }),
} as const;

/** A bot as the command line sees it. */
export type BotInfo = {
  id: string;
  name: string;
  role: string;
  /** "chief" leads a project's repo; a "task" bot is a chief's temporary helper. */
  kind: "bot" | "chief" | "task";
  /** The project a chief or task bot belongs to. */
  project: string | null;
  working: boolean;
};

export type ProjectInfo = {
  name: string;
  repoPath: string;
  chief: string;
  taskBots: string[];
};

/** One message or activity line in a chat, already worded. */
export type ChatLine = {
  at: number;
  kind: "user" | "bot" | "activity" | "error";
  /** Who said it; null for activity nobody in particular did. */
  author: string | null;
  text: string;
  /** Where a message sent from outside the app came from. */
  source?: string;
  /** Emoji people and bots put on it, oldest first. */
  reactions?: ChatReaction[];
};

/** Who put which emoji on a message ("You" for the human). */
export type ChatReaction = { emoji: string; by: string };

/** How a bot's turn went, for `ngb ask` and the MCP `ask_bot` tool. */
export type Reply = {
  bot: string;
  /**
   * "asked" means the turn ended on a question for the human; "timeout" that
   * the wait ran out while the bot kept working.
   */
  status: "replied" | "asked" | "failed" | "stopped" | "timeout";
  text: string;
  /** Files the bot sent during the turn, as absolute paths. */
  files: string[];
  question?: { text: string; options: string[] };
  error?: string;
  /** The emoji the bot put on the message, often its whole answer to thanks. */
  reaction?: string;
};

export type Status = {
  /** `where` names the group chat a bot is working in; null for its own chat. */
  working: { bot: string; where: string | null }[];
  /** Approvals and takeovers waiting on the human in the app. */
  waiting: { bot: string; text: string }[];
  idle: string[];
};

type Results = {
  bots: { bots: BotInfo[]; projects: ProjectInfo[] };
  status: Status;
  tell: { bot: string };
  ask: Reply;
  chat: { bot: BotInfo; lines: ChatLine[] };
};

export type Method = keyof typeof PARAMS;
/** What a caller passes (defaults may be left out). */
export type Params<M extends Method> = z.input<(typeof PARAMS)[M]>;
/** What the app's handler receives, after defaults. */
export type ParsedParams<M extends Method> = z.output<(typeof PARAMS)[M]>;
export type Result<M extends Method> = Results[M];

/** Every request line; each method then checks its own params. */
export const REQUEST = z.object({
  id: z.number().int().nonnegative(),
  method: z.string(),
  params: z.unknown().optional(),
});
export type Request = z.infer<typeof REQUEST>;

/** A request gets any number of progress lines, then exactly one result or error. */
export type Response =
  | { id: number; result: unknown }
  | { id: number; error: string }
  | { id: number; progress: string };
