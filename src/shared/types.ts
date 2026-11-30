// The domain model shared by the main process (source of truth) and the renderer.

// A bot's look. Names and colors never change once shipped, since bots, packs
// and mods keep them; marks from before eyes have none and get slanted ones.
// The order is the look picker's: colors around the wheel, bright then deep.
export const MARK_COLORS = {
  red: "#e5484d",
  orange: "#ef7a2c",
  amber: "#f2a93b",
  lime: "#8fbf3c",
  green: "#5bbd78",
  teal: "#4fb3a7",
  sky: "#3aa6e2",
  blue: "#4a7cf6",
  purple: "#8b5cf0",
  magenta: "#c04fd0",
  pink: "#e0559c",
  wine: "#91304a",
  brown: "#8e5f3f",
  tan: "#c29970",
  olive: "#888f3d",
  forest: "#31825a",
  navy: "#2c4a86",
  plum: "#66428a",
  slate: "#5c718a",
  gray: "#6e6e73",
  black: "#1c1c1e",
} as const;
export type MarkColor = keyof typeof MARK_COLORS;

export const MARK_SHAPES = [
  "circle",
  "blob",
  "square",
  "pill",
  "capsule",
  "triangle",
  "diamond",
  "hexagon",
  "cloud",
  "drop",
  "heart",
  "star",
  "flower",
  "burst",
  "mochi",
  "bear",
] as const;
export type MarkShape = (typeof MARK_SHAPES)[number];

export const MARK_EYES = [
  "slanted",
  "dots",
  "wide",
  "glance",
  "happy",
  "sleepy",
  "wink",
  "sparkle",
] as const;
export type MarkEyes = (typeof MARK_EYES)[number];

/** How a bot looks everywhere: a colored shape with two eyes. */
export type Mark = {
  color: MarkColor;
  shape: MarkShape;
  /** Unset is the slanted eyes every mark started with. */
  eyes?: MarkEyes;
};

export type Bot = {
  id: string;
  name: string;
  /** Short job label shown as a chip, e.g. "Meal prepping". */
  role: string;
  instructions: string;
  mark: Mark;
  /** Connectors this bot may use. */
  connectorIds: string[];
  createdAt: number;
  /** A model to think with instead of the team's default, e.g. a stronger one for a chief. */
  model?: ModelRef;
  /** Set for a repo's chief and its task bots. */
  projectId?: string;
  /** Set only for temporary task bots, which retire once their work is merged. */
  task?: BotTask;
  /** "home": works in the app's home folder (theme.css, mods) instead of the shared computer. */
  workspace?: "home";
  /**
   * Background work (routines, task work, teammates' queued messages) stops
   * for the day after this many turns. Unset means no cap; turns the human
   * starts never count and are never stopped.
   */
  backgroundCap?: number;
};

/** A git repository with a chief bot that hands work to temporary task bots. */
export type Project = {
  id: string;
  name: string;
  repoPath: string;
  /** The branch task bots start from and merge back into. */
  baseBranch: string;
  /** Where `origin` points. Without one, work is merged locally instead of through pull requests. */
  remote?: string | null;
  chiefBotId: string;
  /** How this project's bots run commands; unset asks every time. */
  commandPolicy?: CommandPolicy;
  /** Who merges finished work; unset means the human merges each one. */
  mergePolicy?: MergePolicy;
  /** Auto-merge only low-risk changes. High-risk ones always wait for the human. */
  lowRiskOnly?: boolean;
  /** How many task bots may work at once; more wait in the queue. */
  maxTaskBots?: number;
  /** Whether the chief sends a daily standup; unset means yes. */
  standup?: boolean;
  /** Tasks the chief has taken on that no task bot has picked up yet, first up first. */
  queue?: QueuedTask[];
  /** The chief's notes on working in this repo, which every task bot reads. */
  notes?: string;
  /** How to test, lint, typecheck and build, as found in the repo. */
  commands?: RepoCommands;
  /** What merged in the last few days, for digests and standups. */
  shipped?: ShippedTask[];
  /** When the chief last sent the human a digest of finished work. */
  digestedAt?: number;
  /** When the chief last sent its daily standup. */
  standupAt?: number;
  createdAt: number;
};

/** How much could break if a change is wrong, as the chief judges it in review. */
export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];

/**
 * Who merges a task bot's finished work: the human each time, or the app once
 * the chief approves it ("checks" also waits for its checks to pass).
 */
export const MERGE_POLICIES = ["human", "checks", "approved"] as const;
export type MergePolicy = (typeof MERGE_POLICIES)[number];

/** A project's commands: ask each time, run routine dev commands without asking, or run everything. */
export const COMMAND_POLICIES = ["ask", "routine", "allow"] as const;
export type CommandPolicy = (typeof COMMAND_POLICIES)[number];

/** Work a chief took on, waiting for a free task bot slot. */
export type QueuedTask = {
  id: string;
  /** A short line for lists and digests. */
  title: string;
  /** Everything the task bot needs, as it would get from spawn_task_bot. */
  description: string;
  /** The name its task bot should get. */
  name?: string;
  queuedAt: number;
  /**
   * Set while its task bot is being set up (the branch it's getting), and
   * cleared once the bot exists. One left over from a previous session means
   * the app quit partway, so the half-made worktree is cleaned up first.
   */
  starting?: { slug: string; at: number };
  /** Why its task bot couldn't be set up the last time; it's tried again a little later. */
  failed?: { error: string; at: number };
};

/** Work that landed on the base branch, kept a few days for digests and standups. */
export type ShippedTask = {
  name: string;
  title: string;
  url?: string;
  risk?: Risk;
  /** "policy" when the app merged it under the project's merge policy. */
  by: "policy" | "human";
  at: number;
};

/** A repo's own commands for the everyday checks, e.g. `{ test: "bun run test" }`. */
export type RepoCommands = Partial<
  Record<"test" | "lint" | "typecheck" | "build", string>
>;

/**
 * The chief's verdict on a task bot's work, bound to the commit it reviewed:
 * only that commit may merge on it, and a newer push needs a new review.
 */
export type TaskReview = {
  risk: Risk;
  reason: string;
  at: number;
  sha: string;
};

/**
 * A temporary bot's assignment. It works on its own branch in its own worktree;
 * "review" means its work is done and waiting to be merged (through a pull
 * request when there's a remote), and "blocked" that it needs a decision.
 */
export type BotTask = {
  description: string;
  /** A short line for lists and digests; the description's first line when unset. */
  title?: string;
  branch: string;
  worktreePath: string;
  /** The commit the branch started from. Reviews fall back to it when git can't tell where the branch last met its base. */
  startCommit: string;
  chiefId: string;
  status: "working" | "review" | "blocked";
  /** The chief's review of the work as it stands; cleared when the bot goes back to work. */
  review?: TaskReview;
  /** The commit the chief last read with review_task_bot. Approving needs it to be the branch's head. */
  reviewed?: { sha: string; at: number };
  /** Set while the app merges approved work under the project's policy, or waits for its checks first. */
  autoMerge?: "checks" | "merging";
  /** When it last stopped working (done or blocked), so a digest knows what's new. */
  settledAt?: number;
  /** What it's blocked on, in its own words. */
  blocker?: string;
  /** Set once the branch has had commits of its own; "merged" only means something after that. */
  hasWork?: boolean;
  /** How many commits the base branch has that this branch doesn't, as of the last check. */
  behind?: number;
  prUrl: string | null;
  /**
   * Sent back to work while every slot was taken: it starts on `trigger` as
   * soon as one frees up, ahead of new tasks, so the limit holds.
   */
  resume?: { trigger: string; at: number };
  /** The queued task it was started from, so a start the app quit partway through isn't repeated. */
  queuedId?: string;
};

export type Conversation = {
  id: string;
  kind: "direct" | "group";
  /** Groups can be named; direct chats use the bot's name. */
  name: string | null;
  botIds: string[];
  pinned: boolean;
  /** When it was pinned: pins keep that order at the top of the sidebar, whatever's newest. */
  pinnedAt?: number;
  unread: boolean;
  preview: string;
  updatedAt: number;
};

/** A file in the shared computer's workspace. `path` is relative to the workspace root. */
/** A file on disk. `path` is absolute; bots only ever see their own workspace and the shared computer. */
export type FileRef = { path: string; name: string; size: number };

export type EventIcon =
  | "routine"
  | "message-out"
  | "message-in"
  | "memory"
  | "file"
  | "terminal"
  | "browser"
  | "skill"
  | "connector"
  | "spawn"
  | "retire"
  | "git"
  | "info"
  /** A note a mod posted. */
  | "mod";

/**
 * An emoji on a message, like a tapback in Messages: one per person, the
 * human's or a bot's. Reacting again replaces it.
 */
export type Reaction = {
  emoji: string;
  /** The bot that reacted; absent for the human. */
  botId?: string;
  at: number;
};

type ItemBase = {
  id: string;
  conversationId: string;
  createdAt: number;
  /** Oldest first. Only messages (yours, a bot's, a file it sent) get them. */
  reactions?: Reaction[];
};

export type UserItem = ItemBase & {
  kind: "user";
  text: string;
  attachments: FileRef[];
  replyTo?: string;
  /** Where a message sent from outside the app came from, e.g. "the terminal" or "Claude Code". */
  source?: string;
};
export type BotItem = ItemBase & {
  kind: "bot";
  botId: string;
  text: string;
  streaming?: boolean;
};
/**
 * What a bot reasoned on its way to the reply below it, as the model shares it
 * (often a summary, in Markdown). It's for the human: bots never see thoughts
 * in their history.
 */
export type ThoughtsItem = ItemBase & {
  kind: "thoughts";
  botId: string;
  text: string;
  /** Time spent thinking, without the tool calls in between. */
  durationMs: number;
  /** True while a stretch of reasoning streams in. */
  streaming?: boolean;
};
/** A one-line activity note, e.g. `New routine "Weekly meal prep"`. */
export type EventItem = ItemBase & {
  kind: "event";
  botId: string | null;
  icon: EventIcon;
  text: string;
  /** Who the event points at, e.g. the bot that was messaged. */
  targetBotId?: string;
  /** Extra context the bots see in their history (never shown inline). */
  detail?: string;
  /** Set on the one line a routine run leaves when it found nothing new. */
  quietRun?: QuietRun;
};

/** A routine run that found nothing worth saying: what it did, folded under one faint line. */
export type QuietRun = {
  routineId: string;
  steps: { icon: EventIcon; text: string }[];
};
export type FileItem = ItemBase & {
  kind: "file";
  botId: string;
  file: FileRef;
};
export type ChoiceItem = ItemBase & {
  kind: "choice";
  botId: string;
  question: string;
  options: string[];
  answer: number | null;
};
export type ApprovalStatus = "pending" | "allowed" | "denied" | "expired";
export type ApprovalItem = ItemBase & {
  kind: "approval";
  botId: string;
  /** The tool asking, e.g. run_command. */
  tool?: string;
  title: string;
  /** The exact thing being approved, e.g. the command line. */
  detail: string;
  /** What "Always allow" would save, e.g. `git`. Absent when it can't be generalized. */
  alwaysLabel?: string;
  status: ApprovalStatus;
  /** Set when a bot asks to load its draft of a mod or theme.css: what would change. */
  changes?: DraftChanges;
};
/** One line of a diff: a hunk header (`@@ -1,3 +1,4 @@`), or a line starting with +, - or a space. */
export type DiffLine = {
  kind: "add" | "remove" | "context" | "hunk";
  text: string;
};
/** A bot's draft of a mod (or of theme.css), shown on its approval card before any of it runs. */
export type DraftChanges = {
  /** The mod's folder, or "theme.css". */
  target: string;
  files: {
    /** Inside the mod's folder, e.g. `main.js`; `theme.css` for the theme. */
    path: string;
    isNew: boolean;
    added: number;
    removed: number;
    lines: DiffLine[];
  }[];
  /** Some lines didn't fit on the card; the draft's folder has them all. */
  truncated: boolean;
};
/** The bot needs the human to drive its computer (logins, 2FA, CAPTCHAs). */
export type TakeoverItem = ItemBase & {
  kind: "takeover";
  botId: string;
  reason: string;
  status: "pending" | "done" | "expired";
};
export type ErrorItem = ItemBase & {
  kind: "error";
  botId: string | null;
  text: string;
};

export type Item =
  | UserItem
  | BotItem
  | ThoughtsItem
  | EventItem
  | FileItem
  | ChoiceItem
  | ApprovalItem
  | TakeoverItem
  | ErrorItem;
export type ItemKind = Item["kind"];

export type Routine = {
  id: string;
  botId: string;
  name: string;
  instructions: string;
  /** Standard 5-field cron expression, evaluated in local time. */
  cron: string;
  enabled: boolean;
  lastRunAt: number | null;
  createdAt: number;
  /**
   * What the bot noted for its next run (the last CI run it saw, the pull
   * requests it reviewed), so each check reports only what's new.
   */
  state?: string;
  /**
   * Read-only commands (gh pr list, gh run list) whose output changes only
   * when there's news. The app runs them before each scheduled run, without
   * the model, and wakes the bot only when what they print has changed since
   * its last run. See routine-watch.ts.
   */
  watch?: string[];
  /** Runs on its provider's light model at low effort, for quick checks. */
  light?: boolean;
  /** What the app saw the last time it ran `watch`. */
  watched?: WatchCheck;
};

/** The app's last look at what a routine watches, and what its bot has already seen. */
export type WatchCheck = {
  /** When the app last ran the watch commands. */
  at: number;
  /** Why the last check failed (offline, gh signed out); the bot isn't woken until one works. */
  error?: string;
  /** A fingerprint of what they printed before the bot's last finished run. */
  seen?: string;
  /** What they printed before the run that's waiting or running now; it becomes `seen` once that run finishes. */
  waking?: string;
};

export type Memory = {
  id: string;
  botId: string;
  text: string;
  createdAt: number;
};

export type Skill = {
  id: string;
  name: string;
  description: string;
  body: string;
  createdAt: number;
};

export type Connector =
  | {
      id: string;
      name: string;
      description: string;
      kind: "http";
      url: string;
      headers: Record<string, string>;
    }
  | {
      id: string;
      name: string;
      description: string;
      kind: "stdio";
      command: string;
      args: string[];
      env: Record<string, string>;
    };

export type ApprovalRule = {
  id: string;
  tool: string;
  /** What it covers, e.g. "git commit" for run_command. */
  match: string;
  /** The project whose bots it covers; null for bots outside projects. */
  scope?: string | null;
  createdAt: number;
};

/**
 * Where bots do their thinking: any OpenAI-compatible AI gateway, or a Claude,
 * ChatGPT or GitHub Copilot subscription through the Claude Code, Codex or
 * Copilot CLI app on this Mac.
 */
export const PROVIDERS = ["gateway", "claude", "codex", "copilot"] as const;
export type ProviderId = (typeof PROVIDERS)[number];

/** How hard a Claude, ChatGPT or Copilot model thinks before it answers, least to most. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/**
 * A model on a provider, e.g. `{ provider: "claude", model: "opus" }`. No
 * effort means the model's default; gateways ignore it.
 */
export type ModelRef = { provider: ProviderId; model: string; effort?: Effort };

type GatewayPreset = {
  id: string;
  name: string;
  baseURL: string;
  needsKey: boolean;
  /** The header the key goes in, when it isn't `Authorization: Bearer`. */
  keyHeader?: string;
  /** What a model ID looks like on this gateway. */
  modelHint?: string;
};

export const GATEWAY_PRESETS = [
  {
    id: "openai",
    name: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    needsKey: true,
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseURL: "https://openrouter.ai/api/v1",
    needsKey: true,
  },
  {
    id: "portkey",
    name: "Portkey",
    baseURL: "https://api.portkey.ai/v1",
    needsKey: true,
    keyHeader: "x-portkey-api-key",
    modelHint: "@openai-prod/gpt-5.4-mini",
  },
  {
    id: "vercel",
    name: "Vercel",
    baseURL: "https://ai-gateway.vercel.sh/v1",
    needsKey: true,
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    baseURL:
      "https://gateway.ai.cloudflare.com/v1/ACCOUNT_ID/GATEWAY_ID/compat",
    needsKey: true,
  },
  {
    id: "litellm",
    name: "LiteLLM",
    baseURL: "http://localhost:4000/v1",
    needsKey: false,
  },
  {
    id: "ollama",
    name: "Ollama",
    baseURL: "http://localhost:11434/v1",
    needsKey: false,
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    baseURL: "http://localhost:1234/v1",
    needsKey: false,
  },
  { id: "custom", name: "Custom", baseURL: "", needsKey: false },
] as const satisfies readonly GatewayPreset[];
export type GatewayPresetId = (typeof GATEWAY_PRESETS)[number]["id"];

export const gatewayPreset = (id: GatewayPresetId): GatewayPreset | undefined =>
  GATEWAY_PRESETS.find((preset) => preset.id === id);

export type GatewaySettings = {
  preset: GatewayPresetId;
  baseURL: string;
  model: string;
  /** Whether screenshots may be sent to the model. */
  vision: boolean;
  /** A cheaper model for light routines (quick checks); empty uses `model`. */
  lightModel?: string;
  /** The key itself never leaves the main process. */
  hasApiKey: boolean;
};

/**
 * Where your photo comes from: your GitHub photo while the GitHub CLI is
 * signed in (until you choose another), a picture of your own, or none, for
 * your initials.
 */
export type PhotoSource = "github" | "mine" | "none";

export type Settings = {
  onboarded: boolean;
  userName: string;
  photo: PhotoSource;
  theme: "system" | "light" | "dark";
  /** Scales the text in chats; 1 is the standard size. */
  textSize: number;
  /** Which provider bots think with unless they have a model of their own. */
  provider: ProviderId;
  /** Who takes a turn, in order, when `provider` can't (a plan's limit, a rate limit, a sign-in). */
  fallback: ProviderId[];
  gateway: GatewaySettings;
  /** "default" lets Claude Code pick the recommended model for the plan. */
  claude: { model: string; effort?: Effort };
  /** Empty lets Codex pick its default model. */
  codex: { model: string; effort?: Effort };
  /** Empty lets Copilot pick (Auto, on plans that have it). */
  copilot: { model: string; effort?: Effort };
  /** Running shell commands on this Mac: ask every time, or just do it. */
  commandPolicy: "ask" | "allow";
  /** Keeps the Mac from sleeping while bots work or a routine is about to run. */
  keepAwake: boolean;
  /** Skills other agent tools installed on this Mac that bots may use, by name. None until the human turns one on. */
  hostSkills: string[];
};

export type TerminalEntry = {
  id: string;
  botId: string;
  command: string;
  output: string;
  exitCode: number | null;
  startedAt: number;
};

export type ScreenInfo = {
  botId: string;
  url: string;
  title: string;
  controlledBy: "bot" | "user";
  working: boolean;
};

/** What's kept of a removed bot (such as a retired task bot) so its old messages stay attributed. */
export type FormerBot = Pick<Bot, "id" | "name" | "mark">;

/** What a chat is waiting on the human for: its latest unanswered ask. */
export type Waiting = {
  kind: "approval" | "takeover" | "question";
  /** The ask in a few words ("Needs approval: Run git push", or the question). */
  text: string;
};

export type Snapshot = {
  settings: Settings;
  bots: Bot[];
  conversations: Conversation[];
  routines: Routine[];
  memories: Memory[];
  skills: Skill[];
  /** Skills that ship with the app, for tools installed on this Mac (Kite, Acre). */
  builtinSkills: Skill[];
  connectors: Connector[];
  approvalRules: ApprovalRule[];
  projects: Project[];
  formerBots: FormerBot[];
  /** Conversation id -> bots currently working in it. */
  working: Record<string, string[]>;
  /** Paused by the human: no new turns start until they resume. */
  paused: boolean;
  /** Conversation id -> what it waits on the human for (approvals, takeovers, questions). */
  waiting: Record<string, Waiting>;
  workspaceDir: string;
  /** Your photo as a data URL (GIFs animate), or null for your initials. */
  photo: string | null;
};

export type SearchResult =
  | { kind: "group"; conversationId: string; title: string; subtitle: string }
  | {
      kind: "agent";
      conversationId: string;
      botId: string;
      title: string;
      subtitle: string;
    }
  | {
      kind: "message";
      conversationId: string;
      itemId: string;
      /** The bot that wrote it; absent for your own messages. */
      botId?: string;
      title: string;
      subtitle: string;
    };

/** What a project bot has changed: commits on its branch plus edits not yet committed. */
export type Changes = {
  commits: { hash: string; subject: string }[];
  files: { path: string; added: number; removed: number }[];
  untracked: string[];
  /** Unified diff, cut short when huge. */
  patch: string;
  truncated: boolean;
};

export type WorkspaceEntry = {
  path: string;
  name: string;
  dir: boolean;
  size: number;
  modifiedAt: number;
};
