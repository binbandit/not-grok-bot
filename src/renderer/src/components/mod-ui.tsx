import type { LucideIcon } from "lucide-react";
import {
  AlarmClock,
  Bell,
  Bookmark,
  Bot as BotIcon,
  Calendar,
  Check,
  CircleAlert,
  Clock,
  Coffee,
  Copy,
  Dices,
  Eye,
  FileText,
  Flag,
  Folder,
  GitPullRequest,
  Globe,
  Heart,
  Info,
  Link,
  MessageCircle,
  Moon,
  Pencil,
  Plus,
  Puzzle,
  Search,
  Send,
  Settings,
  Sparkles,
  SquareTerminal,
  Star,
  Sun,
  Tag,
  Trash,
  X,
  Zap,
} from "lucide-react";
import type { ComponentType, ErrorInfo, ReactNode } from "react";
import * as React from "react";
import { Component, createContext, createElement, use, useMemo } from "react";
import { BotAvatar, MarkGlyph } from "@/components/mark";
import { Markdown } from "@/components/markdown";
import type { MenuEntry } from "@/components/menu";
import {
  Button,
  Chip,
  cx,
  Field,
  Group,
  IconButton,
  inputClass,
  Row,
  Segmented,
  Toggle,
  textareaClass,
} from "@/components/ui";
import { api } from "@/lib/bridge";
import type {
  ReplaceableName,
  Replacement,
  SlotEntry,
  SlotName,
  SlotProps,
} from "@/lib/mod-ui";
import {
  addReplacement,
  addToSlot,
  REPLACEABLE_NAMES,
  SLOT_NAMES,
  slotEntries,
  TAB_SLOTS,
  useReplacement,
  useSlot,
} from "@/lib/mod-ui";
import { useMods } from "@/lib/mods";
import { actions, useStore } from "@/lib/store";
import { describeModError } from "@/shared/mod-errors";
import { modBot, modConversation, modMessage } from "@/shared/mod-views";
import type {
  NgbUi,
  UiIconName,
  UiKit,
  UiReact,
  UiReplaceable,
  UiSetup,
} from "@/shared/ngb";
import type { Bot, Item, Project } from "@/shared/types";

// Mods' ui.js in the window: where their components go (slots), the pieces
// they can swap (replaceable), the error boundary every one of them renders
// in, and the loader that imports each saved version.

const SETUP_TIMEOUT_MS = 10_000;
const DEFAULT_ORDER = 100;
const modUrl = (folder: string) => `ngb-mod://${folder}`;

// ---------------------------------------------------------------------------
// Errors: shown inline where the mod's piece would be, and sent to status.json
// ---------------------------------------------------------------------------

const reported = new Set<string>();

/** Tells main (for status.json) once per distinct error, however many copies throw it. */
function reportRuntime(mod: string, where: string, error: unknown) {
  const message = describeModError(error, modUrl(mod));
  const key = `${mod}\n${where}\n${message}`;
  if (!reported.has(key)) {
    reported.add(key);
    void api.reportModUi(mod, { in: where, runtimeError: message });
  }
  return message;
}

function ModError({ mod, error }: { mod: string; error: string }) {
  const name = useMods(
    (state) => state.mods.find(({ folder }) => folder === mod)?.name ?? mod
  );
  return (
    <span
      className="bg-danger/10 text-danger inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] leading-[15px]"
      data-testid={`mod-error-${mod}`}
      title={`${name}: ${error}`}
    >
      <CircleAlert className="shrink-0" size={11} />
      <span className="truncate">
        {name}: {error}
      </span>
    </span>
  );
}

type BoundaryProps = {
  mod: string;
  where: string;
  /** What shows besides the error, e.g. the built-in piece a replacement wrapped. */
  fallback?: ReactNode;
  children: ReactNode;
};

/** A mod's component that throws shows a small error instead; the rest of the app carries on. */
class ModBoundary extends Component<BoundaryProps, { error: string | null }> {
  override state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo) {
    this.setState({
      error: reportRuntime(this.props.mod, this.props.where, error),
    });
  }

  override render() {
    if (this.state.error === null) {
      return this.props.children;
    }
    return (
      <>
        <ModError error={this.state.error} mod={this.props.mod} />
        {this.props.fallback ?? null}
      </>
    );
  }
}

// ---------------------------------------------------------------------------
// Slots and replaceable pieces
// ---------------------------------------------------------------------------

type ComponentSlot = Exclude<SlotName, "message.menu">;

/** One entry of a slot: the app's own as is, a mod's inside its boundary. */
export function SlotEntryView<N extends ComponentSlot>({
  entry,
  props,
  where,
}: {
  entry: SlotEntry<N>;
  props: SlotProps<N>;
  where: string;
}) {
  const view = createElement(entry.value as ComponentType<SlotProps<N>>, props);
  return entry.mod === null ? (
    view
  ) : (
    <ModBoundary key={entry.key} mod={entry.mod} where={where}>
      {view}
    </ModBoundary>
  );
}

/**
 * A named place mods add to. Renders nothing (not even `wrap`) while it's
 * empty, so an unused slot leaves the layout as it was. `props` is only
 * worked out when something is there.
 */
export function Slot<N extends ComponentSlot>({
  name,
  props,
  wrap,
}: {
  name: N;
  props: () => SlotProps<N>;
  wrap?: string;
}) {
  const entries = useSlot(name);
  if (entries.length === 0) {
    return null;
  }
  const shared = props();
  const views = entries.map((entry) => (
    <SlotEntryView
      entry={entry}
      key={entry.key}
      props={shared}
      where={`slot ${name}`}
    />
  ));
  return wrap ? <div className={wrap}>{views}</div> : views;
}

/** What `Original` renders: the built-in piece a replacement wraps, with its own props. */
const OriginalContext = createContext<(() => ReactNode) | null>(null);

/** One component for every Original, so wrapping never remounts the built-in (a composer keeps its draft). */
function OriginalPiece() {
  return use(OriginalContext)?.() ?? null;
}

type ViewState = { bots: Bot[]; projects: Project[] };

/**
 * Makes a built-in piece swappable with ngb.replace. `view` turns its props
 * into what mods are handed. Without a replacement it's the piece itself,
 * and doesn't follow the team: every message bubble and sidebar row is one,
 * so that would redraw them all whenever a bot changes.
 */
export function replaceable<N extends ReplaceableName, P extends object>(
  name: N,
  Original: ComponentType<P>,
  view: (props: P, state: ViewState) => UiReplaceable[N]
) {
  function Replaced({
    replacement,
    props,
  }: {
    replacement: Replacement<N>;
    props: P;
  }) {
    const bots = useStore((state) => state.bots);
    const projects = useStore((state) => state.projects);
    const original = createElement(Original, props);
    const viewed: UiReplaceable[ReplaceableName] = view(props, {
      bots,
      projects,
    });
    const handed: Record<string, unknown> = {
      ...viewed,
      Original: OriginalPiece,
    };
    return (
      <OriginalContext value={() => original}>
        <ModBoundary
          fallback={original}
          key={replacement.key}
          mod={replacement.mod}
          where={`replace ${name}`}
        >
          {createElement(replacement.value, handed)}
        </ModBoundary>
      </OriginalContext>
    );
  }
  function Replaceable(props: P) {
    const replacement: Replacement<N> | undefined = useReplacement(name);
    return replacement ? (
      <Replaced props={props} replacement={replacement} />
    ) : (
      createElement(Original, props)
    );
  }
  Replaceable.displayName = `Replaceable(${name})`;
  return Replaceable;
}

/** Mods' items for a message's right-click menu, each guarded like a component. */
export function modMenuEntries(item: Item): MenuEntry[] {
  const state = useStore.getState();
  const conversation = state.conversations.find(
    ({ id }) => id === item.conversationId
  );
  if (!conversation) {
    return [];
  }
  const props = {
    message: modMessage(item),
    conversation: modConversation(conversation, state.bots),
  };
  return slotEntries("message.menu").flatMap((entry) => {
    const mod = entry.mod ?? "app";
    try {
      const items = entry.value(props);
      return (Array.isArray(items) ? items : items ? [items] : []).map(
        (menuItem) => ({
          label: String(menuItem.label),
          icon: <Puzzle size={15} />,
          danger: menuItem.danger === true,
          onSelect: () => {
            try {
              menuItem.onClick();
            } catch (error) {
              reportRuntime(mod, "slot message.menu", error);
            }
          },
        })
      );
    } catch (error) {
      reportRuntime(mod, "slot message.menu", error);
      return [];
    }
  });
}

// ---------------------------------------------------------------------------
// What ui.js gets: the kit, read-only hooks and actions
// ---------------------------------------------------------------------------

const ICONS: Record<UiIconName, LucideIcon> = {
  "alarm-clock": AlarmClock,
  bell: Bell,
  bookmark: Bookmark,
  bot: BotIcon,
  calendar: Calendar,
  check: Check,
  "circle-alert": CircleAlert,
  clock: Clock,
  coffee: Coffee,
  copy: Copy,
  dices: Dices,
  eye: Eye,
  "file-text": FileText,
  flag: Flag,
  folder: Folder,
  "git-pull-request": GitPullRequest,
  globe: Globe,
  heart: Heart,
  info: Info,
  link: Link,
  "message-circle": MessageCircle,
  moon: Moon,
  pencil: Pencil,
  plus: Plus,
  puzzle: Puzzle,
  search: Search,
  send: Send,
  settings: Settings,
  sparkles: Sparkles,
  "square-terminal": SquareTerminal,
  star: Star,
  sun: Sun,
  tag: Tag,
  trash: Trash,
  x: X,
  zap: Zap,
};

function Icon({
  name,
  size = 16,
  className,
}: {
  name: UiIconName;
  size?: number;
  className?: string;
}) {
  const Glyph = ICONS[name] ?? Puzzle;
  return <Glyph className={className} size={size} />;
}

const kit = {
  Button,
  IconButton,
  Group,
  Row,
  Field,
  Chip,
  Toggle,
  Segmented,
  MarkGlyph,
  BotAvatar,
  Markdown,
  Icon,
  inputClass,
  textareaClass,
  cx,
};

type PropsOf<C> = C extends (props: infer P) => unknown ? P : never;
type KitComponent = Exclude<keyof UiKit, "inputClass" | "textareaClass" | "cx">;
/** Props ngb.d.ts promises a kit component takes that the real one doesn't. Must be none. */
type Unpromised = {
  [K in KitComponent]: Exclude<
    keyof PropsOf<UiKit[K]>,
    keyof PropsOf<(typeof kit)[K]>
  >;
}[KitComponent];
/** Turns into an error naming the props when ngb.d.ts and the kit drift apart. */
type Checked<T, Missing> = [Missing] extends [never] ? T : { drift: Missing };

/** React's own hooks and createElement, under the subset ngb.d.ts describes. */
type UnlistedReact = Exclude<keyof UiReact, keyof typeof React>;

// JSX elements and mods' UiNode are the same values; the casts only trade
// React's own types for the self-contained ones in ngb.d.ts (checked above).
const uiKit = kit as unknown as Checked<UiKit, Unpromised>;
const uiReact = React as unknown as Checked<UiReact, UnlistedReact>;

const hooks: NgbUi["hooks"] = {
  useBots: () => {
    const bots = useStore((state) => state.bots);
    const projects = useStore((state) => state.projects);
    return useMemo(
      () => bots.map((bot) => modBot(bot, projects)),
      [bots, projects]
    );
  },
  useConversations: () => {
    const conversations = useStore((state) => state.conversations);
    const bots = useStore((state) => state.bots);
    return useMemo(
      () =>
        [...conversations]
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((conversation) => modConversation(conversation, bots)),
      [conversations, bots]
    );
  },
  useOpenChat: () => {
    const open = useStore((state) =>
      state.conversations.find(({ id }) => id === state.selectedId)
    );
    const bots = useStore((state) => state.bots);
    return useMemo(
      () => (open ? modConversation(open, bots) : null),
      [open, bots]
    );
  },
  useMessages: (conversationId) => {
    const items = useStore((state) => state.items[conversationId]);
    return useMemo(() => (items ?? []).map(modMessage), [items]);
  },
  useSettings: () => {
    const settings = useStore((state) => state.settings);
    return useMemo(
      () => ({
        userName: settings.userName,
        theme: settings.theme,
        textSize: settings.textSize,
      }),
      [settings]
    );
  },
  useWorking: () => {
    const working = useStore((state) => state.working);
    // A copy, so a mod can't change the app's state under it.
    return useMemo(() => structuredClone(working), [working]);
  },
};

// ---------------------------------------------------------------------------
// Loading ui.js
// ---------------------------------------------------------------------------

type Running = {
  version: number;
  setup: UiSetup;
  stop: () => Promise<void>;
  slots: Set<string>;
  replaces: Set<string>;
};

const timeout = <T,>(work: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`setup took longer than ${ms / 1000} seconds`)),
      ms
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** Runs one version's setup with an ngb whose additions all come out again on stop. */
async function start(
  folder: string,
  version: number,
  setup: UiSetup
): Promise<Running> {
  const removers: (() => void)[] = [];
  const slots = new Set<string>();
  const replaces = new Set<string>();
  let live = true;
  let added = 0;
  const keep = (remove: () => void) => {
    if (!live) {
      remove();
      return () => undefined;
    }
    removers.push(remove);
    return remove;
  };

  const ngb: NgbUi = {
    mod: folder,
    React: uiReact,
    h: uiReact.createElement,
    ui: uiKit,
    hooks,
    actions: {
      openChat: (conversationId) => void actions.select(conversationId),
      openSettings: (tab) => actions.openModal({ kind: "settings", tab }),
      openComputer: (botId) => actions.openComputer(botId),
      send: (conversationId, text) =>
        api.send(conversationId, { text: String(text), attachments: [] }),
      runCommand: async (id) => {
        const result = await api.runModCommand(folder, id, null);
        if ("error" in result) {
          throw new Error(result.error);
        }
      },
    },
    call: async (name, input) => {
      const result = await api.callMod(folder, name, input);
      if ("error" in result) {
        throw new Error(result.error);
      }
      return result.value;
    },
    slot: (name, component, ...options) => {
      if (!SLOT_NAMES.includes(name)) {
        throw new Error(
          `ngb.slot: there's no slot "${name}" (there are ${SLOT_NAMES.join(", ")})`
        );
      }
      if (typeof component !== "function") {
        throw new Error(`ngb.slot "${name}": the component must be a function`);
      }
      const [settings] = options;
      const title =
        settings && "title" in settings ? String(settings.title) : undefined;
      if (TAB_SLOTS.includes(name) && !title) {
        throw new Error(`ngb.slot "${name}": a tab needs { title }`);
      }
      added += 1;
      slots.add(name);
      return keep(
        addToSlot(name, {
          key: `${folder}:${version}:${added}`,
          mod: folder,
          order: settings?.order ?? DEFAULT_ORDER,
          title,
          // A mod's function component, which the boundary guards when it renders.
          value: component as never,
        })
      );
    },
    replace: (name, component) => {
      if (!REPLACEABLE_NAMES.includes(name)) {
        throw new Error(
          `ngb.replace: there's no "${name}" to replace (there are ${REPLACEABLE_NAMES.join(", ")})`
        );
      }
      if (typeof component !== "function") {
        throw new Error(
          `ngb.replace "${name}": the component must be a function`
        );
      }
      added += 1;
      replaces.add(name);
      return keep(
        addReplacement(name, {
          key: `${folder}:${version}:${added}`,
          mod: folder,
          value: component as never,
        })
      );
    },
  };

  const stopAdditions = () => {
    live = false;
    for (const remove of removers.splice(0)) {
      remove();
    }
  };
  try {
    const cleanup = await timeout(
      Promise.resolve(setup(ngb)),
      SETUP_TIMEOUT_MS
    );
    return {
      version,
      setup,
      slots,
      replaces,
      stop: async () => {
        try {
          await cleanup?.();
        } catch (error) {
          reportRuntime(folder, "cleanup", error);
        }
        stopAdditions();
      },
    };
  } catch (error) {
    stopAdditions();
    throw error;
  }
}

const running = new Map<string, Running>();
const queues = new Map<string, Promise<void>>();

/** Brings one mod's ui.js to `version` (null: unload it). A version that fails leaves the last good one in place. */
async function sync(folder: string, version: number | null) {
  const current = running.get(folder);
  if (current?.version === version) {
    return;
  }
  if (version === null) {
    await current?.stop();
    running.delete(folder);
    return;
  }
  const fail = (error: unknown) =>
    void api.reportModUi(folder, {
      version,
      ok: false,
      error: describeModError(error, modUrl(folder)),
    });
  let setup: unknown;
  try {
    // The version is part of the path, so the files ui.js imports reload with it.
    const module: { default?: unknown } = await import(
      /* @vite-ignore */ `${modUrl(folder)}/${version}/ui.js`
    );
    setup = module.default;
  } catch (error) {
    fail(error);
    return;
  }
  if (typeof setup !== "function") {
    fail(
      new Error(
        "ui.js must default-export its setup: export default function setup(ngb) { … }"
      )
    );
    return;
  }
  await current?.stop();
  try {
    const next = await start(folder, version, setup as UiSetup);
    running.set(folder, next);
    void api.reportModUi(folder, {
      version,
      ok: true,
      slots: [...next.slots],
      replaces: [...next.replaces],
    });
  } catch (error) {
    fail(error);
    running.delete(folder);
    if (current) {
      // Bring the last good version back.
      await start(folder, current.version, current.setup)
        .then((again) => running.set(folder, again))
        .catch(() => undefined);
    }
  }
}

/** A stack frame in a mod's file, naming the mod. */
const MOD_FRAME = /ngb-mod:\/\/(?<folder>[a-z0-9_-]+)\//u;

/** Mods' errors outside a component (an event handler, a timer) are theirs to hear about too. */
function attributeUncaught(error: unknown) {
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  const folder = MOD_FRAME.exec(stack)?.groups?.folder;
  if (folder) {
    reportRuntime(folder, "ui.js", error);
  }
}

/** Call once at startup: keeps each mod's ui.js in step with what main says it has. */
export function initModUi() {
  const follow = () => {
    const wanted = new Map(
      useMods
        .getState()
        .mods.map(({ folder, enabled, ui }) => [folder, enabled ? ui : null])
    );
    for (const folder of running.keys()) {
      if (!wanted.has(folder)) {
        wanted.set(folder, null);
      }
    }
    for (const [folder, version] of wanted) {
      const queued = (queues.get(folder) ?? Promise.resolve()).then(() =>
        sync(folder, version)
      );
      queues.set(folder, queued);
    }
  };
  useMods.subscribe(follow);
  follow();
  window.addEventListener("error", (event) => attributeUncaught(event.error));
  window.addEventListener("unhandledrejection", (event) =>
    attributeUncaught(event.reason)
  );
}

/** Built-in entries go in slots the same way mods' do. */
export function addBuiltIn<N extends ComponentSlot>(
  slot: N,
  entry: Omit<SlotEntry<N>, "mod">
) {
  return addToSlot(slot, { ...entry, mod: null });
}
