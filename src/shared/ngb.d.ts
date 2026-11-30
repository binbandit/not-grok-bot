// The Not Grok Bot mod API. main.js's setup(ngb) gets `Ngb` (the main
// process); ui.js's setup(ngb) gets `NgbUi` (the window).
// Not Grok Bot writes this file to its home folder on every start, from the
// types the app itself is built against, so it always matches this version.
// Edits to the copy in the home folder are overwritten.

// ---------------------------------------------------------------------------
// What mods see of the app
// ---------------------------------------------------------------------------

export type MarkColor =
  | "black"
  | "brown"
  | "red"
  | "orange"
  | "amber"
  | "green"
  | "teal"
  | "blue"
  | "purple"
  | "pink"
  | "gray"
  | "lime"
  | "sky"
  | "magenta"
  | "wine"
  | "tan"
  | "olive"
  | "forest"
  | "navy"
  | "plum"
  | "slate";

export type MarkShape =
  | "circle"
  | "blob"
  | "square"
  | "pill"
  | "triangle"
  | "hexagon"
  | "cloud"
  | "drop"
  | "heart"
  | "star"
  | "diamond"
  | "flower"
  | "mochi"
  | "bear"
  | "burst"
  | "capsule";

export type MarkEyes =
  | "slanted"
  | "dots"
  | "happy"
  | "wink"
  | "glance"
  | "sleepy"
  | "sparkle"
  | "wide";

/**
 * How a bot looks everywhere: a colored shape with two eyes. `eyes` unset is
 * "slanted". A name this version doesn't know is drawn as one it does.
 */
export type ModMark = { color: MarkColor; shape: MarkShape; eyes?: MarkEyes };

/** A bot, as mods see it. */
export type ModBot = {
  id: string;
  name: string;
  /** Its job label, e.g. "Meal prepping". */
  role: string;
  mark: ModMark;
  /** The repo project it belongs to (a chief or a task bot), by name. */
  project: string | null;
  /** Set only for a repo's temporary task bots. */
  task: {
    description: string;
    branch: string;
    /** "review": its work is committed and waiting to be merged; "blocked": it needs a decision. */
    status: "working" | "review" | "blocked";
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
  unread: boolean;
  pinned: boolean;
  /** The line under it in the sidebar. */
  preview: string;
  updatedAt: number;
};

/** One item in a chat. */
export type ModMessage = {
  id: string;
  conversationId: string;
  /** "user" is the human; "bot" a bot's message; "thoughts" its reasoning; the rest are cards and notes. */
  kind:
    | "user"
    | "bot"
    | "thoughts"
    | "event"
    | "file"
    | "choice"
    | "approval"
    | "takeover"
    | "error";
  /** The bot it's from; null for the human and the app. */
  botId: string | null;
  /** Its text, or what it's about (a file's name, a question). */
  text: string;
  /** True while a bot is still writing it. */
  streaming: boolean;
  createdAt: number;
  /** Emoji people and bots put on it, like tapbacks, oldest first. One each. */
  reactions: ModReaction[];
};

/** An emoji on a message. */
export type ModReaction = {
  emoji: string;
  /** The bot that reacted; null for the human. */
  botId: string | null;
  at: number;
};

// ---------------------------------------------------------------------------
// main.js: the main process
// ---------------------------------------------------------------------------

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
  /** The bot of the chat on screen (a group's first member), or the bot whose computer ran it. */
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

/** What main.js's setup(ngb) is handed. Everything a mod adds goes away when it reloads or is turned off. */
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
  /** Adds a Markdown panel to the Mods tab of each bot's computer. */
  panel: (panel: ModPanel) => void;
  /**
   * Answers ui.js's ngb.call(name, input). Return anything structured clone
   * can carry; throwing rejects the call with the error's message.
   */
  handle: (
    name: string,
    handler: (input: unknown, ctx: CommandContext) => unknown
  ) => void;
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

/** main.js default-exports this. It may be async, and may return a cleanup. */
export type Setup = (
  ngb: Ngb
) => Cleanup | undefined | Promise<Cleanup | undefined>;

// ---------------------------------------------------------------------------
// ui.js: the window
// ---------------------------------------------------------------------------

/** A React element. Make them with ngb.h, which is React.createElement. */
export type UiElement = {
  readonly type: unknown;
  readonly props: unknown;
  readonly key: string | null;
};

/** Anything a component can render. */
export type UiNode =
  | UiElement
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly UiNode[];

/** A function component. */
export type UiComponent<Props = Record<string, never>> = (
  props: Props
) => UiNode;

/** The parts of React mods need. It's the app's own React, so hooks work. */
export type UiReact = {
  createElement: (
    type: string | UiComponent<never> | symbol,
    props?: Record<string, unknown> | null,
    ...children: UiNode[]
  ) => UiElement;
  Fragment: symbol;
  useState: <T>(
    initial: T | (() => T)
  ) => [T, (next: T | ((previous: T) => T)) => void];
  useEffect: (
    effect: () => (() => unknown) | undefined,
    deps?: readonly unknown[]
  ) => undefined;
  useMemo: <T>(make: () => T, deps: readonly unknown[]) => T;
  useCallback: <T extends (...args: never[]) => unknown>(
    callback: T,
    deps: readonly unknown[]
  ) => T;
  useRef: <T>(initial: T) => { current: T };
};

/** The icons ui.Icon draws (Lucide's, the app's own set). */
export type UiIconName =
  | "alarm-clock"
  | "bell"
  | "bookmark"
  | "bot"
  | "calendar"
  | "check"
  | "circle-alert"
  | "clock"
  | "coffee"
  | "copy"
  | "dices"
  | "eye"
  | "file-text"
  | "flag"
  | "folder"
  | "git-pull-request"
  | "globe"
  | "heart"
  | "info"
  | "link"
  | "message-circle"
  | "moon"
  | "pencil"
  | "plus"
  | "puzzle"
  | "search"
  | "send"
  | "settings"
  | "sparkles"
  | "square-terminal"
  | "star"
  | "sun"
  | "tag"
  | "trash"
  | "x"
  | "zap";

/** The app's own building blocks, so mods look native. */
export type UiKit = {
  Button: UiComponent<{
    variant?: "primary" | "secondary" | "mochi" | "danger";
    size?: "sm" | "md" | "lg";
    onClick?: () => void;
    disabled?: boolean;
    title?: string;
    className?: string;
    children?: UiNode;
  }>;
  /** A round icon button; `label` is its tooltip and accessible name. */
  IconButton: UiComponent<{
    label: string;
    onClick?: () => void;
    disabled?: boolean;
    className?: string;
    children?: UiNode;
  }>;
  /** An iOS-style grouped list card, of Rows. */
  Group: UiComponent<{
    title?: UiNode;
    caption?: UiNode;
    children?: UiNode;
  }>;
  /** One line of a Group; clickable when it has onClick. */
  Row: UiComponent<{
    onClick?: () => void;
    className?: string;
    children?: UiNode;
  }>;
  /** A labelled form field; children gets the id for its input. */
  Field: UiComponent<{
    label: UiNode;
    hint?: UiNode;
    children: (id: string) => UiNode;
  }>;
  Chip: UiComponent<{ className?: string; children?: UiNode }>;
  Toggle: UiComponent<{
    checked: boolean;
    onChange: (checked: boolean) => void;
    label: string;
  }>;
  Segmented: UiComponent<{
    value: string;
    options: { value: string; label: UiNode }[];
    onChange: (value: string) => void;
  }>;
  /** A bot's mark. */
  MarkGlyph: UiComponent<{ mark: ModMark; size?: number; className?: string }>;
  /** A bot's mark in a round tile, as in the sidebar. */
  BotAvatar: UiComponent<{ mark: ModMark; size?: number }>;
  /** Markdown, styled like chat messages. Links open in the browser. */
  Markdown: UiComponent<{ text: string; className?: string }>;
  Icon: UiComponent<{ name: UiIconName; size?: number; className?: string }>;
  /** Class names for a text input and a textarea, as the app styles them. */
  inputClass: string;
  textareaClass: string;
  /** Joins class names, skipping false and empty ones. */
  cx: (...classes: (string | false | null | undefined)[]) => string;
};

/** Read-only app state. They're React hooks: call them while a component renders. */
export type UiHooks = {
  useBots: () => ModBot[];
  /** Every chat, newest first. */
  useConversations: () => ModConversation[];
  /** The chat on screen. */
  useOpenChat: () => ModConversation | null;
  /** A chat's messages, oldest first, once the chat has been opened. */
  useMessages: (conversationId: string) => ModMessage[];
  useSettings: () => {
    userName: string;
    theme: "system" | "light" | "dark";
    textSize: number;
  };
  /** Chat id → the bots working in it now. */
  useWorking: () => Record<string, string[]>;
};

export type UiActions = {
  openChat: (conversationId: string) => void;
  /** A Settings tab by id ("general", "models", "permissions", "connectors", "skills", "mods", "data") or a mod tab's title. */
  openSettings: (tab?: string) => void;
  openComputer: (botId: string) => void;
  /** Sends a message as the human, like the composer. */
  send: (conversationId: string, text: string) => Promise<void>;
  /** Runs one of this mod's main.js commands. */
  runCommand: (id: string) => Promise<void>;
};

/** A context menu item (message.menu). */
export type UiMenuItem = {
  label: string;
  onClick: () => void;
  danger?: boolean;
};

/** Named places mods add to, and what each one is handed. */
export type UiSlots = {
  /** Above the chat list. */
  "sidebar.top": UiComponent;
  /** Under the chat list, above the settings button. */
  "sidebar.bottom": UiComponent;
  /** The chat header's right side, before the computer and details buttons. */
  "chat.header": UiComponent<{ conversation: ModConversation }>;
  /** Under the bot in a chat with no messages yet. */
  "chat.empty": UiComponent<{ conversation: ModConversation }>;
  /** Beside the composer, after the attach button. */
  "composer.actions": UiComponent<{ conversation: ModConversation }>;
  /** Under a message's bubble. */
  "message.footer": UiComponent<{
    message: ModMessage;
    conversation: ModConversation;
  }>;
  /** Items in a message's right-click menu. Return null to add none. */
  "message.menu": (props: {
    message: ModMessage;
    conversation: ModConversation;
  }) => UiMenuItem | UiMenuItem[] | null;
  /** A section in a bot's details panel. */
  "details.sections": UiComponent<{ bot: ModBot }>;
  /** A whole tab in a bot's computer (needs { title }). */
  "inspector.tabs": UiComponent<{ bot: ModBot }>;
  /** A whole Settings tab (needs { title }). */
  "settings.tabs": UiComponent;
  /** Over everything, for floating things; position it yourself. */
  "app.overlay": UiComponent;
};

/** Slots that are tabs need a title; `order` sorts entries (built-in tabs are 10 to 70, mods default to 100). */
export type UiSlotOptions<N extends keyof UiSlots> = N extends
  | "inspector.tabs"
  | "settings.tabs"
  ? [options: { title: string; order?: number }]
  : [options?: { order?: number }];

/** Built-in pieces a mod can swap for its own, and what each is handed. */
export type UiReplaceable = {
  "sidebar.row": { conversation: ModConversation; selected: boolean };
  "sidebar.pin": { conversation: ModConversation; selected: boolean };
  "chat.header": { conversation: ModConversation };
  "chat.empty": { conversation: ModConversation };
  "message.bot": { message: ModMessage };
  composer: { conversation: ModConversation };
};

/** A replacement gets the piece's props and `Original`: render it (ngb.h(Original)) to wrap the built-in. */
export type UiReplacement<N extends keyof UiReplaceable> = UiComponent<
  UiReplaceable[N] & { Original: UiComponent }
>;

/** What ui.js's setup(ngb) is handed. What it adds goes away when the mod reloads or is turned off. */
export type NgbUi = {
  mod: string;
  React: UiReact;
  /** React.createElement: h("div", { style: { color: "var(--link)" } }, "Hi"). */
  h: UiReact["createElement"];
  ui: UiKit;
  hooks: UiHooks;
  actions: UiActions;
  /** Calls a handler this mod's main.js registered with ngb.handle. */
  call: (name: string, input?: unknown) => Promise<unknown>;
  /** Adds a component to a slot. Returns a function that takes it out again. */
  slot: <N extends keyof UiSlots>(
    name: N,
    component: UiSlots[N],
    ...options: UiSlotOptions<N>
  ) => () => void;
  /** Swaps a built-in piece for this component. The last mod to replace a piece wins. Returns undo. */
  replace: <N extends keyof UiReplaceable>(
    name: N,
    component: UiReplacement<N>
  ) => () => void;
};

/** ui.js default-exports this. It may be async, and may return a cleanup. */
export type UiSetup = (
  ngb: NgbUi
) => Cleanup | undefined | Promise<Cleanup | undefined>;
