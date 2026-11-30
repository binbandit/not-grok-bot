import { create } from "zustand";
import { api, on } from "@/lib/bridge";
import { chatBeside, chatOrder, sidebarChats } from "@/lib/chat-order";
import { groupBy, indexById, stableMap } from "@/lib/lookups";
import { CLAUDE_BALANCED } from "@/shared/models";
import type {
  Bot,
  FormerBot,
  Item,
  ScreenInfo,
  Snapshot,
  TerminalEntry,
} from "@/shared/types";

export type Modal =
  /** `tab`: a built-in SettingsTab, or a mod tab's key or title. */
  | { kind: "settings"; tab?: string }
  | { kind: "new-chat" }
  | { kind: "create-bot" }
  | { kind: "file"; path: string }
  | { kind: "skill"; skillId: string | null }
  /** ⌘K: jump to any chat, project or setting, or run a common action. */
  | { kind: "switcher" }
  /** ⌘/: every keyboard shortcut. */
  | { kind: "shortcuts" };

export type SettingsTab =
  | "general"
  | "models"
  | "permissions"
  | "connectors"
  | "skills"
  | "mods"
  | "data"
  | "developer";

type State = Snapshot & {
  ready: boolean;
  items: Record<string, Item[]>;
  selectedId: string | null;
  /** The right-hand inspector: a bot's computer, or the chat's details. */
  panel: "computer" | "details" | null;
  computerBotId: string | null;
  modal: Modal | null;
  replyTo: Item | null;
  searching: boolean;
  /** What search opens with, when the switcher hands a query over. */
  searchQuery: string;
  /** A message to scroll to and flash once its chat is open (from search). */
  focusItemId: string | null;
  /** Words for the composer to take up (a starter picked), for the chat it's in. */
  prefill: { conversationId: string; text: string } | null;
  /** Projects folded shut in the sidebar. */
  collapsedProjects: string[];
  /** Projects whose many task bots are listed one by one instead of summed up. */
  expandedTasks: string[];
  screens: Record<string, ScreenInfo>;
  terminal: TerminalEntry[];
};

const sortItems = (items: Item[]) =>
  items.sort((a, b) => a.createdAt - b.createdAt);

export const useStore = create<State>()(() => ({
  ready: false,
  settings: {
    onboarded: false,
    userName: "",
    photo: "github",
    theme: "system",
    textSize: 1,
    gateway: {
      preset: "openai",
      baseURL: "",
      model: "",
      vision: true,
      hasApiKey: false,
    },
    provider: "gateway",
    fallback: [],
    claude: { model: CLAUDE_BALANCED },
    codex: { model: "" },
    copilot: { model: "" },
    commandPolicy: "ask",
    keepAwake: true,
    hostSkills: [],
  },
  bots: [],
  conversations: [],
  routines: [],
  memories: [],
  skills: [],
  connectors: [],
  approvalRules: [],
  projects: [],
  formerBots: [],
  working: {},
  paused: false,
  waiting: {},
  workspaceDir: "",
  builtinSkills: [],
  photo: null,
  items: {},
  selectedId: null,
  panel: null,
  computerBotId: null,
  modal: null,
  replyTo: null,
  searching: false,
  searchQuery: "",
  focusItemId: null,
  prefill: null,
  collapsedProjects: [],
  expandedTasks: [],
  screens: {},
  terminal: [],
}));

const set = useStore.setState;
const get = useStore.getState;

/**
 * Where to go when the open chat disappears (a task bot retired, a bot or group
 * deleted): a task bot's chat hands over to its chief, anything else to the
 * most recent chat. Undefined while the open chat still exists.
 */
function replacementFor(state: State, patch: Partial<Snapshot>) {
  const open = state.conversations.find(({ id }) => id === state.selectedId);
  if (!open) {
    return;
  }
  // A bot is removed before its chat, so react to whichever goes first.
  const chatGone = patch.conversations?.every(({ id }) => id !== open.id);
  const botsGone = patch.bots
    ? !open.botIds.some((botId) => patch.bots?.some(({ id }) => id === botId))
    : false;
  if (!(chatGone || botsGone)) {
    return;
  }
  const chiefId = state.bots.find(({ id }) => id === open.botIds[0])?.task
    ?.chiefId;
  const others = (patch.conversations ?? state.conversations).filter(
    ({ id }) => id !== open.id
  );
  const chiefChat = others.find(
    (conversation) =>
      conversation.kind === "direct" && conversation.botIds[0] === chiefId
  );
  const [latest] = others.sort((a, b) => b.updatedAt - a.updatedAt);
  return (chiefChat ?? latest)?.id ?? null;
}

let initialized = false;

export const actions = {
  async init() {
    // React's strict mode runs effects twice in development; subscribe once.
    if (initialized) {
      return;
    }
    initialized = true;
    const snapshot = await api.bootstrap();
    set({ ...snapshot, ready: true });
    on("snapshot", (patch) => {
      const replacement = replacementFor(get(), patch);
      set(patch);
      if (replacement !== undefined) {
        void actions.select(replacement);
      }
    });
    on("items", ({ conversationId, upserts, removed = [] }) => {
      const current = get().items[conversationId];
      if (!current) {
        return;
      }
      // A cleared chat takes all its items out at once, so look them up by id.
      const gone = new Set(removed);
      const next = current.filter((item) => !gone.has(item.id));
      for (const item of upserts) {
        const at = next.findIndex((existing) => existing.id === item.id);
        if (at === -1) {
          next.push(item);
        } else {
          next[at] = item;
        }
      }
      set({ items: { ...get().items, [conversationId]: sortItems(next) } });
    });
    on("screen", (screen) =>
      set({ screens: { ...get().screens, [screen.botId]: screen } })
    );
    on("terminal", (entry) => {
      const terminal = get().terminal.filter(
        (existing) => existing.id !== entry.id
      );
      set({ terminal: [...terminal, entry].slice(-200) });
    });
    on(
      "focusConversation",
      ({ conversationId }) => void actions.select(conversationId)
    );
    on("openComputer", ({ botId }) =>
      set({ panel: "computer", computerBotId: botId })
    );
    set({ terminal: await api.terminalLog() });

    const [first] = [...get().conversations].sort(
      (a, b) => b.updatedAt - a.updatedAt
    );
    if (first) {
      await actions.select(first.id);
    }
    window.addEventListener(
      "focus",
      () => void api.setViewing(get().selectedId)
    );
  },

  async select(conversationId: string | null) {
    const conversation = get().conversations.find(
      (candidate) => candidate.id === conversationId
    );
    set({
      selectedId: conversationId,
      replyTo: null,
      searching: false,
      // The computer follows the chat you open.
      computerBotId: conversation?.botIds[0] ?? get().computerBotId,
    });
    await api.setViewing(conversationId);
    if (conversationId && !get().items[conversationId]) {
      const items = await api.listItems(conversationId);
      set({ items: { ...get().items, [conversationId]: items } });
    }
  },

  togglePanel(panel: "computer" | "details") {
    set({ panel: get().panel === panel ? null : panel });
  },

  openComputer(botId: string) {
    set({ panel: "computer", computerBotId: botId });
  },

  openModal(modal: Modal | null) {
    set({ modal });
  },

  setReplyTo(item: Item | null) {
    set({ replyTo: item });
  },

  setSearching(searching: boolean, query = "") {
    set({ searching, searchQuery: query });
  },

  /** Puts words in a chat's composer, to edit and send. */
  prefill(conversationId: string, text: string) {
    set({ prefill: { conversationId, text } });
  },

  /** Opens a chat on one of its messages, which scrolls into view and flashes. */
  async openMessage(conversationId: string, itemId: string) {
    await actions.select(conversationId);
    set({ focusItemId: itemId });
  },

  /** Shows the open chat's details, or hides them. */
  toggleDetails() {
    if (get().selectedId) {
      actions.togglePanel("details");
    }
  },

  /** Shows the open chat's bot's computer, or hides it. */
  toggleComputer() {
    const state = get();
    const botId = state.conversations.find(({ id }) => id === state.selectedId)
      ?.botIds[0];
    if (!botId) {
      return;
    }
    if (state.panel === "computer" && state.computerBotId === botId) {
      set({ panel: null });
      return;
    }
    actions.openComputer(botId);
  },

  toggleProject(projectId: string) {
    const collapsed = get().collapsedProjects;
    set({
      collapsedProjects: collapsed.includes(projectId)
        ? collapsed.filter((id) => id !== projectId)
        : [...collapsed, projectId],
    });
  },

  toggleTasks(projectId: string) {
    const expanded = get().expandedTasks;
    set({
      expandedTasks: expanded.includes(projectId)
        ? expanded.filter((id) => id !== projectId)
        : [...expanded, projectId],
    });
  },

  /** ⌘1 to ⌘9: the nth chat down the sidebar. */
  openChatAt(index: number) {
    const state = get();
    const chat = chatOrder(
      sidebarChats(state),
      state.collapsedProjects,
      state.expandedTasks
    )[index];
    if (chat) {
      void actions.select(chat.id);
    }
  },

  /** ⌥⌘↑ and ⌥⌘↓: the chat above or below the open one. */
  openChatBeside(step: 1 | -1) {
    const state = get();
    const order = chatOrder(
      sidebarChats(state),
      state.collapsedProjects,
      state.expandedTasks
    );
    const id = chatBeside(order, state.selectedId, step);
    if (id) {
      void actions.select(id);
    }
  },
};

export const useSelectedConversation = () =>
  useStore(
    (state) =>
      state.conversations.find(
        (conversation) => conversation.id === state.selectedId
      ) ?? null
  );

const botIndex = indexById<Bot>();
const formerBotIndex = indexById<FormerBot>();
const botNames = stableMap((bot: Bot) => bot.name);

/** A bot by id, for selectors that run in every message or row. */
export const findBot = (bots: Bot[], botId: string | null | undefined) =>
  botId ? botIndex(bots).get(botId) : undefined;

export const useBot = (botId: string | null | undefined) =>
  useStore((state) => findBot(state.bots, botId) ?? null);

/** Who wrote a message: a current bot, or one that has since been removed. */
export const useAuthor = (botId: string | null | undefined) =>
  useStore(
    (state) =>
      findBot(state.bots, botId) ??
      (botId ? formerBotIndex(state.formerBots).get(botId) : undefined) ??
      null
  );

const taskBotGroups = groupBy((bot: Bot) =>
  bot.task ? bot.projectId : undefined
);
const NO_BOTS: Bot[] = [];

/** A project's task bots, in team order. */
export const useTaskBots = (projectId: string) =>
  useStore((state) => taskBotGroups(state.bots).get(projectId) ?? NO_BOTS);

/** The team's names, the same array until one of them changes (for @mentions). */
export const useBotNames = () => useStore((state) => botNames(state.bots));
