import type { BotUsage } from "@/shared/background-work";
import type {
  ImportChoices,
  ImportedPack,
  OpenedPack,
  SharedPack,
  SharePlan,
  ShareRequest,
} from "@/shared/packs";
import type { PlansInfo } from "@/shared/plans";
import type { ProjectPolicy } from "@/shared/policy";
import type { TeammateTemplateId } from "@/shared/teammate-templates";
import type {
  Bot,
  Changes,
  Connector,
  Conversation,
  Effort,
  FileRef,
  GatewayPresetId,
  Item,
  Mark,
  Project,
  Routine,
  ScreenInfo,
  SearchResult,
  Settings,
  Skill,
  Snapshot,
  TerminalEntry,
  WorkspaceEntry,
} from "@/shared/types";

export type BotDraft = Pick<Bot, "name" | "role" | "instructions" | "mark"> &
  Partial<Pick<Bot, "workspace">>;
/** Leaving `watch` or `light` out keeps what the routine has; an empty `watch` removes it. */
export type RoutineDraft = Pick<
  Routine,
  "botId" | "name" | "instructions" | "cron"
> &
  Partial<Pick<Routine, "watch" | "light">>;
export type SkillDraft = Pick<Skill, "name" | "description" | "body">;
export type ConnectorDraft = DistributiveOmit<Connector, "id">;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export type GatewayDraft = {
  preset: GatewayPresetId;
  baseURL: string;
  model: string;
  vision: boolean;
  /** `undefined` keeps the saved key, `""` clears it. */
  apiKey?: string;
  /** For light routines; `undefined` keeps the saved one, `""` clears it. */
  lightModel?: string;
};

export type GatewayTest =
  | { ok: true; reply: string; ms: number }
  | { ok: false; error: string };

export type ProviderModel = {
  id: string;
  label: string;
  /** The efforts the model takes, least to most; none when it has no setting for it. */
  efforts?: Effort[];
  /** What it uses when no effort is picked, when the provider says. */
  defaultEffort?: Effort;
  /** The provider's pick for light routines (quick checks); see lightModel in models.ts. */
  light?: boolean;
};

/** Whether a subscription can be used from this Mac, and with which models. */
export type ProviderStatus =
  | { state: "missing"; hint: string }
  | { state: "signed-out"; hint: string }
  | {
      state: "ready";
      account: string | null;
      models: ProviderModel[];
      /** Where the plan's app reaches its models when it isn't the plan itself: a gateway's host, "Amazon Bedrock". */
      via?: string;
    }
  | { state: "error"; error: string };

export type SubscriptionId = "claude" | "codex" | "copilot";

/** Whether macOS opens the app when the human logs in, for Settings → General. */
export type LoginItem = {
  openAtLogin: boolean;
  /** Turned on, but macOS waits for the human to allow it in System Settings → Login Items. */
  needsApproval: boolean;
};

/** Where the app keeps its things, for Settings → Data. */
export type DataInfo = { dataDir: string; logFile: string; version: string };

/** A skill installed on this Mac for another agent tool (Claude Code, Codex and the like), for Settings → Skills. */
export type HostSkillInfo = {
  name: string;
  description: string;
  /** Its folder, with ~ for the home folder. */
  path: string;
};

export type HostSkillsInfo = {
  skills: HostSkillInfo[];
  /** Folders with a SKILL.md the app can't use, and why. */
  skipped: { path: string; reason: string }[];
};

/** A folder in the home folder's mods/, for Settings → Mods. */
export type ModInfo = {
  /** Its folder name, which identifies it. */
  folder: string;
  name: string;
  description: string;
  enabled: boolean;
  /** When the version that's running started, if one is. Its panels render again when this changes. */
  loadedAt: number | null;
  /** Why its latest main.js didn't load (an older one may still run: see loadedAt). */
  error: string | null;
  /** The version of its ui.js the window should run; null when it has none (or it's off). */
  ui: number | null;
  /** Why the window couldn't load that ui.js. */
  uiError: string | null;
  /** The latest error a handler, command or panel threw while running. */
  runtimeError: string | null;
  tools: number;
  commands: number;
  panels: number;
  /** Slots its ui.js adds to plus pieces it replaces, as of its last load in the window. */
  windowPlaces: number;
};

/** What the window tells main about a mod's ui.js, for status.json. */
export type ModUiReport =
  | { version: number; ok: true; slots: string[]; replaces: string[] }
  | { version: number; ok: false; error: string }
  /** A component or handler of a running ui.js threw. */
  | { in: string; runtimeError: string };

/** A mod's Markdown panel, shown in the Mods tab of a bot's computer. */
export type ModPanelInfo = {
  mod: string;
  modName: string;
  id: string;
  title: string;
};

export type ModsInfo = {
  /** The home folder (AGENTS.md, theme.css and mods/), with ~ for the user's home. */
  home: string;
  /** Started with Option held (or NGB_SAFE_MODE=1): no mods or theme.css loaded. */
  safeMode: boolean;
  mods: ModInfo[];
  panels: ModPanelInfo[];
};

/** The `ngb` command line tool, for Settings → Developer. */
export type NgbCommand = {
  /** Where the link is, or where installing puts it. */
  link: string;
  state: "installed" | "missing" | "stale" | "taken";
  /** Whether the link's folder is on the PATH of the human's shell. */
  onPath: boolean;
  /** An absolute path for MCP configs, which may not see the shell's PATH. */
  absolute: string;
  /** A command that puts the link's folder on the PATH, when it isn't. */
  pathLine: string | null;
};

/** Pointer and keyboard input forwarded from the computer view into a bot's screen. */
export type ScreenInput =
  | {
      type: "mouseDown" | "mouseUp" | "mouseMove";
      x: number;
      y: number;
      button: "left" | "right";
      clickCount: number;
    }
  | { type: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
  | {
      type: "keyDown" | "keyUp";
      keyCode: string;
      modifiers: ("shift" | "control" | "alt" | "meta")[];
    }
  | { type: "char"; keyCode: string };

/**
 * Everything the renderer can ask of the main process. Each method becomes an
 * `ipcMain.handle` channel, so arguments and results must be structured-cloneable.
 */
export type Api = {
  bootstrap: () => Promise<Snapshot>;
  listItems: (conversationId: string) => Promise<Item[]>;
  search: (query: string) => Promise<SearchResult[]>;

  /** Your photo: a picture or GIF you pick, your GitHub photo, or none. A problem comes back to show. */
  choosePhoto: () => Promise<{ error: string } | null>;
  /** A picture dropped on the photo, as its bytes. */
  setPhoto: (bytes: Uint8Array) => Promise<{ error: string } | null>;
  fetchGitHubPhoto: () => Promise<{ error: string } | null>;
  removePhoto: () => Promise<void>;

  saveSettings: (
    patch: Partial<
      Pick<
        Settings,
        | "userName"
        | "theme"
        | "textSize"
        | "commandPolicy"
        | "onboarded"
        | "provider"
        | "fallback"
        | "claude"
        | "codex"
        | "copilot"
        | "keepAwake"
        | "hostSkills"
      >
    >
  ) => Promise<void>;
  saveGateway: (draft: GatewayDraft) => Promise<void>;
  providerStatus: (provider: SubscriptionId) => Promise<ProviderStatus>;
  /** Looks for Claude Code, Codex and Copilot CLI on this Mac, and whether each is signed in. */
  detectProviders: () => Promise<Record<SubscriptionId, ProviderStatus>>;
  /** Today's usage per provider, project and bot, and what's known of each plan's limits. */
  plans: () => Promise<PlansInfo>;
  /** One bot's day: what it used, its routines' runs, and whether its background work waits. */
  botUsage: (botId: string) => Promise<BotUsage>;
  /** Signs in to ChatGPT for Codex in the browser; resolves once it's done. */
  signInCodex: () => Promise<{ ok: true } | { error: string }>;
  /** Signs Codex out of ChatGPT, so another account can sign in. */
  signOutCodex: () => Promise<{ ok: true } | { error: string }>;
  /** Opens Terminal to sign Claude Code in; resolves once Terminal is open, not once signed in. */
  signInClaude: () => Promise<{ ok: true } | { error: string }>;
  /** Opens Terminal to sign the app's Copilot in; resolves once Terminal is open, not once signed in. */
  signInCopilot: () => Promise<{ ok: true } | { error: string }>;
  testGateway: (draft: GatewayDraft) => Promise<GatewayTest>;
  listModels: (
    draft: Pick<GatewayDraft, "baseURL" | "apiKey" | "preset">
  ) => Promise<string[]>;

  createBot: (
    draft: BotDraft
  ) => Promise<{ bot: Bot; conversation: Conversation }>;
  updateBot: (
    id: string,
    patch: Partial<
      BotDraft & Pick<Bot, "connectorIds" | "model" | "backgroundCap">
    >
  ) => Promise<void>;
  /** Removing a task bot discards its work; removing a chief removes its project. */
  deleteBot: (id: string) => Promise<void>;
  suggestMark: () => Promise<Mark>;

  /** Bot packs (.ngbbot): what sharing these bots would carry, for the share sheet. */
  planShare: (botIds: string[]) => Promise<SharePlan>;
  /** Saves a pack where the human picks, secrets left out. Null when they cancel. */
  sharePack: (
    request: ShareRequest
  ) => Promise<SharedPack | { error: string } | null>;
  /** Picks a pack file and previews it. Null when the picker is cancelled. */
  openPack: () => Promise<OpenedPack | { error: string } | null>;
  /** Previews a pack dropped on the window. */
  readPack: (
    text: string,
    fileName: string
  ) => Promise<OpenedPack | { error: string }>;
  /**
   * Adds a previewed pack's bots to the team; its mods arrive switched off. A
   * team pack first asks for its repo, and resolves null if that's cancelled.
   */
  importPack: (
    text: string,
    choices: ImportChoices
  ) => Promise<ImportedPack | { error: string } | null>;
  /** Opens a mod's folder in Finder, to review its code. */
  revealMod: (folder: string) => Promise<void>;

  /** Picks a git repo folder and gives it a chief. Resolves null if the picker is cancelled. */
  addProject: () => Promise<
    { conversationId: string } | { error: string } | null
  >;
  removeProject: (id: string) => Promise<void>;
  /** Hires a developer teammate onto a project with its routines set up, and opens its chat. */
  hireTeammate: (
    projectId: string,
    templateId: TeammateTemplateId
  ) => Promise<{ conversationId: string } | { error: string }>;
  /** Changes how a project runs (its policies) or its repo notes. */
  updateProject: (
    id: string,
    patch: Partial<ProjectPolicy & Pick<Project, "notes">>
  ) => Promise<void>;
  /** The human says a task bot's work is merged (or done): it retires. */
  retireTask: (botId: string, outcome: "merged" | "discarded") => Promise<void>;
  checkMerges: () => Promise<void>;
  /** Merges a task bot's branch into the base branch locally, then retires it. `conflicts` names the files when the branch clashes. */
  mergeTask: (
    botId: string
  ) => Promise<{ ok: true } | { error: string; conflicts?: string[] }>;
  /** Wakes a task bot to merge the latest base into its branch and resolve the conflicts. */
  askToUpdateBranch: (botId: string) => Promise<void>;
  /** Asks the bots in a chat to try their last turn again (after a gateway error). */
  retry: (conversationId: string) => Promise<void>;
  /** A project bot's work so far, for review. Null for bots outside projects. */
  changes: (botId: string) => Promise<Changes | null>;
  createGroup: (botIds: string[], name: string | null) => Promise<Conversation>;
  updateConversation: (
    id: string,
    patch: Partial<Pick<Conversation, "pinned" | "unread" | "name">>
  ) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;

  /** Tells main which chat is on screen so it isn't marked unread or notified. */
  setViewing: (conversationId: string | null) => Promise<void>;
  send: (
    conversationId: string,
    message: { text: string; attachments: FileRef[]; replyTo?: string }
  ) => Promise<void>;
  stop: (conversationId: string) => Promise<void>;
  answerChoice: (itemId: string, option: number) => Promise<void>;
  resolveApproval: (
    itemId: string,
    decision: "once" | "always" | "deny"
  ) => Promise<void>;
  resolveTakeover: (itemId: string) => Promise<void>;
  /** Puts your reaction on a message, replacing yours; null takes it off. */
  react: (itemId: string, emoji: string | null) => Promise<void>;
  /** Opens the Mac's emoji picker over the focused field, to react with any emoji. */
  showEmojiPanel: () => Promise<void>;
  pickAttachments: () => Promise<FileRef[]>;

  /** `state` replaces the routine's notes for its next run; null clears them, leaving it out keeps them. */
  saveRoutine: (
    id: string | null,
    draft: RoutineDraft & { enabled?: boolean; state?: string | null }
  ) => Promise<Routine>;
  deleteRoutine: (id: string) => Promise<void>;
  runRoutine: (id: string) => Promise<void>;
  /** Why the app couldn't run these watch commands for the bot on its own, or null when it can. */
  checkWatch: (botId: string, watch: string[]) => Promise<string | null>;
  describeCron: (
    cron: string
  ) => Promise<{ ok: true; next: number } | { ok: false; error: string }>;

  deleteMemory: (id: string) => Promise<void>;

  saveSkill: (id: string | null, draft: SkillDraft) => Promise<Skill>;
  deleteSkill: (id: string) => Promise<void>;
  /** Looks again for skills other agent tools installed on this Mac. Bots use the ones in `settings.hostSkills`. */
  hostSkills: () => Promise<HostSkillsInfo>;
  /** Opens a skill on this Mac's folder in the Finder, by its name. */
  openHostSkill: (name: string) => Promise<void>;

  saveConnector: (
    id: string | null,
    draft: ConnectorDraft
  ) => Promise<Connector>;
  deleteConnector: (id: string) => Promise<void>;
  testConnector: (
    draft: ConnectorDraft
  ) => Promise<{ ok: true; tools: string[] } | { ok: false; error: string }>;

  deleteApprovalRule: (id: string) => Promise<void>;

  watchScreen: (botId: string | null) => Promise<ScreenInfo | null>;
  screenInput: (botId: string, input: ScreenInput) => Promise<void>;
  setScreenControl: (botId: string, by: "bot" | "user") => Promise<void>;
  navigateScreen: (botId: string, url: string) => Promise<void>;
  /** Teach a task: record what the human does on a bot's screen, then draft a skill from it. */
  startTeaching: (botId: string) => Promise<void>;
  finishTeaching: (
    botId: string,
    goal: string
  ) => Promise<Skill | { error: string }>;
  cancelTeaching: (botId: string) => Promise<void>;
  terminalLog: () => Promise<TerminalEntry[]>;
  /** Browse a bot's folder (its worktree, repo, or the shared computer). `dir` defaults to the root. */
  listFiles: (
    botId: string | null,
    dir: string | null
  ) => Promise<{ root: string; dir: string; entries: WorkspaceEntry[] }>;
  /** `path` is absolute and must be inside one of the bots' folders. */
  readFile: (
    path: string
  ) => Promise<
    | { kind: "text"; text: string }
    | { kind: "image"; dataUrl: string }
    | { kind: "binary" }
  >;
  revealInFinder: (path: string) => Promise<void>;

  /** Saves a chat as Markdown where the human picks. Null when they cancel the dialog. */
  exportChat: (
    conversationId: string
  ) => Promise<{ path: string } | { error: string } | null>;
  dataInfo: () => Promise<DataInfo>;
  openDataFolder: () => Promise<void>;
  revealLogs: () => Promise<void>;
  /** Stops every bot, deletes everything the app keeps, then relaunches it on onboarding. */
  deleteAllData: (options: { computerFiles: boolean }) => Promise<void>;

  modsInfo: () => Promise<ModsInfo>;
  /** Turns a mod off (it stops and stays off across restarts) or back on. */
  setModEnabled: (folder: string, enabled: boolean) => Promise<void>;
  reloadMods: () => Promise<void>;
  openModsFolder: () => Promise<void>;
  /** Shows a bot's draft of a mod (its folder name) or of theme.css in the Finder. */
  openModDraft: (target: string) => Promise<void>;
  /** theme.css as saved; empty in safe mode. */
  themeCss: () => Promise<string>;
  /** A panel's Markdown, rendered for the bot whose computer shows it. */
  renderModPanel: (
    mod: string,
    id: string,
    botId: string | null
  ) => Promise<{ markdown: string } | { error: string }>;
  /** Runs a mod's command, from a mod: link in its panel or its ui.js. */
  runModCommand: (
    mod: string,
    id: string,
    botId: string | null
  ) => Promise<{ ok: true } | { error: string }>;
  reportModUi: (mod: string, report: ModUiReport) => Promise<void>;
  /** ui.js's ngb.call: runs a handler its main.js registered. */
  callMod: (
    mod: string,
    name: string,
    input: unknown
  ) => Promise<{ ok: true; value: unknown } | { error: string }>;

  /** Pauses the whole team (nothing new starts, running turns stop at their next step) or resumes it. */
  setPaused: (paused: boolean) => Promise<void>;
  loginItem: () => Promise<LoginItem>;
  /** Opens the app hidden at login, in the menu bar, so routines keep running after a restart. */
  setOpenAtLogin: (open: boolean) => Promise<LoginItem>;
  openLoginItemsSettings: () => Promise<void>;

  ngbCommand: () => Promise<NgbCommand>;
  /** Links `ngb` into a folder on the PATH. */
  installNgbCommand: () => Promise<NgbCommand | { error: string }>;
  removeNgbCommand: () => Promise<NgbCommand>;
};

/** Push events from main to the renderer. */
export type Events = {
  snapshot: Partial<Omit<Snapshot, "workspaceDir">>;
  /** New and changed items in a chat, and the ids of any taken out of it. */
  items: { conversationId: string; upserts: Item[]; removed?: string[] };
  /** A JPEG frame of a bot's screen, sent only while the computer view watches it. */
  frame: { botId: string; jpeg: Uint8Array; width: number; height: number };
  screen: ScreenInfo;
  terminal: TerminalEntry;
  focusConversation: { conversationId: string };
  openComputer: { botId: string };
  /** A command picked from the app menu (or its shortcut). */
  menu: MenuEvent;
  mods: ModsInfo;
  /** theme.css was saved. */
  themeCss: { css: string };
};

export type MenuCommand =
  | "new-chat"
  | "add-project"
  | "settings"
  | "search"
  | "previous-chat"
  | "next-chat"
  | "mod-settings"
  | "go-to"
  | "shortcuts"
  | "details"
  | "computer";

/** ⌘1 to ⌘9 open the chat at that position down the sidebar, counting from 0. */
export type MenuEvent =
  | { command: MenuCommand }
  | { command: "open-chat"; index: number };

/**
 * What main implements: the same methods, except work that doesn't wait can
 * return its value directly (IPC wraps every result in a promise anyway).
 */
export type Handlers = {
  [K in keyof Api]: (
    ...args: Parameters<Api[K]>
  ) => ReturnType<Api[K]> | Awaited<ReturnType<Api[K]>>;
};
