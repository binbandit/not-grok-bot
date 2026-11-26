// The Not Grok Bot mod API: what a mod's setup(ngb) is handed.
// Not Grok Bot writes this file to its home folder on every start, from the
// types the app itself is built against, so it always matches this version.
// Edits to the copy in the home folder are overwritten.

/** A bot, as mods see it. */
export type ModBot = {
  id: string;
  name: string;
  /** Its job label, e.g. "Meal prepping". */
  role: string;
  /** The repo project it belongs to (a chief or a task bot), by name. */
  project: string | null;
  /** Set only for a repo's temporary task bots. */
  task: {
    description: string;
    branch: string;
    /** "review": its work is committed and waiting to be merged. */
    status: "working" | "review";
    prUrl: string | null;
  } | null;
};

/** A chat: a bot's own (direct) chat, or a group. */
export type ModConversation = {
  id: string;
  kind: "direct" | "group";
  /** The group's name, or the bot's name for a direct chat. */
  name: string;
  botIds: string[];
};

/** A JSON Schema for a tool's input. The top level must be an object. */
export type JsonSchema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  [keyword: string]: unknown;
};

export type ToolContext = {
  /** The bot calling the tool. */
  bot: ModBot;
  /** The chat it is working in. */
  conversation: ModConversation;
  /** Aborts when the human presses Stop or the app quits. */
  signal: AbortSignal;
};

export type ModTool<
  Input extends Record<string, unknown> = Record<string, unknown>,
> = {
  /** Letters, digits and _ (e.g. "forecast"). Bots see it as mod_<mod>__<name>. */
  name: string;
  /** What it does and when to use it, written for the bot. */
  description: string;
  /** JSON Schema of the input; leave out for a tool without input. */
  input?: JsonSchema;
  /** "ask" puts each call through the human's approval in the chat first. */
  approval?: "ask";
  /**
   * Returns the result for the bot: text, or anything JSON can carry.
   * Throwing tells the bot it failed. The input is what the model sent,
   * following your schema as it understood it: check what matters.
   */
  run: (input: Input, ctx: ToolContext) => unknown;
};

export type CommandContext = {
  /** The chat on screen, if any. */
  conversation: ModConversation | null;
  /** The bot of the chat on screen (a group's first member), or the bot whose computer shows a panel. */
  bot: ModBot | null;
};

export type ModCommand = {
  /** Letters, digits and - (e.g. "standup"). A panel link mod:standup runs it. */
  id: string;
  /** The label in the Mods menu. */
  title: string;
  run: (ctx: CommandContext) => unknown;
};

export type PanelContext = {
  /** The bot whose computer the panel shows in. */
  bot: ModBot | null;
};

export type ModPanel = {
  /** Letters, digits and - (e.g. "inbox"). */
  id: string;
  /** Its heading in the Mods tab. */
  title: string;
  /**
   * Returns Markdown. It runs each time the panel shows, on its refresh
   * button, and after a mod: link in it runs. Links like mod:<command-id>
   * run this mod's command; other links open in the browser.
   */
  render: (ctx: PanelContext) => string | Promise<string>;
};

export type ModEvents = {
  /** A new message in any chat, from the human (from: null) or a bot. Sent once it's finished. */
  message: {
    conversation: ModConversation;
    from: ModBot | null;
    text: string;
  };
  /** A task bot's work is committed and waiting to be merged. */
  "task-ready": {
    bot: ModBot;
    project: string;
    branch: string;
    prUrl: string | null;
  };
  /** A bot finished a turn. `reply` is everything it said in it ("" if nothing). */
  "turn-end": {
    bot: ModBot;
    conversation: ModConversation;
    reply: string;
  };
};

/** A bot, by name (any case) or id. */
export type BotRef = string;

/** What setup(ngb) is handed. Everything a mod adds goes away when it reloads or is turned off. */
export type Ngb = {
  /** This mod's folder name, e.g. "weather". */
  mod: string;
  /** A folder for this mod's own files (state, caches). Writing inside mods/ would reload the mod. */
  dataDir: string;
  /** Adds a tool every bot gets. */
  tool: <Input extends Record<string, unknown> = Record<string, unknown>>(
    tool: ModTool<Input>
  ) => void;
  /** Adds an item to the Mods menu. */
  command: (command: ModCommand) => void;
  /** Adds a panel to the Mods tab of each bot's computer. */
  panel: (panel: ModPanel) => void;
  /** Calls `handler` on each event. */
  on: <E extends keyof ModEvents>(
    event: E,
    handler: (event: ModEvents[E]) => unknown
  ) => void;
  /** The team, as it is now. */
  bots: () => ModBot[];
  /** Posts a note (one line, plus optional detail it expands to) into a bot's own chat. The bot sees it too. */
  post: (note: { bot: BotRef; text: string; detail?: string }) => void;
  /** Sends a bot a message in its own chat, as if the human wrote it. The bot answers it like any message. */
  ask: (message: { bot: BotRef; text: string }) => void;
  /** Shows a macOS notification. */
  notify: (notification: { title: string; body?: string }) => void;
};

/** Runs when the mod reloads or is turned off: stop timers, close servers. */
export type Cleanup = () => unknown;

/** A mod's main.js default-exports this. It may be async, and may return a cleanup. */
export type Setup = (
  ngb: Ngb
) => Cleanup | undefined | Promise<Cleanup | undefined>;
