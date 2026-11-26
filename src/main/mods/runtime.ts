import { existsSync, readdirSync, realpathSync, watch } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { JSONSchema7, ToolSet } from "ai";
import { jsonSchema, tool } from "ai";
import { z } from "zod";
import type { Run } from "@/agent/tools";
import { waitFor } from "@/agent/waiters";
import type { Workspace } from "@/computer/workspace";
import { log } from "@/logs";
import type { Manifest } from "@/mods/definitions";
import {
  entryError,
  folderError,
  inputSchemaOf,
  modStatus,
  parseManifest,
  toolError,
  toolName,
} from "@/mods/definitions";
import { diffLines } from "@/mods/diff";
import type { Draft } from "@/mods/drafts";
import { createDrafts, THEME } from "@/mods/drafts";
import type { Deliver } from "@/mods/events";
import { createEventFeed } from "@/mods/events";
import { MOD_EVENTS } from "@/mods/guide";
import { prepareHome } from "@/mods/home";
import {
  carryVersion,
  syntaxErrorAt,
  syntaxErrorIn,
  timeout,
  VERSION_PARAM,
} from "@/mods/modules";
import { serveModFiles } from "@/mods/protocol";
import { readTheme, watchTheme } from "@/mods/theme";
import type { Services } from "@/services";
import type { Events, ModsInfo, ModUiReport } from "@/shared/api";
import { describeModError } from "@/shared/mod-errors";
import { findBot, modBot, modConversation } from "@/shared/mod-views";
import type {
  CommandContext,
  ModCommand,
  ModEvents,
  ModPanel,
  ModTool,
  Ngb,
  Setup,
  ToolContext,
} from "@/shared/ngb";
import type { ApprovalItem, DraftChanges } from "@/shared/types";
import { directConversationId } from "@/store";

// Mods are folders of JavaScript in ~/.config/not-grok-bot/mods, run in the
// main process as trusted code. Each loads on start and reloads on save; a
// version that fails to load leaves the last good one running. theme.css,
// the other customization, is watched here too.

const RELOAD_DEBOUNCE_MS = 150;
const SETUP_TIMEOUT_MS = 10_000;
const CLEANUP_TIMEOUT_MS = 2000;
/** How long a command or a panel's render may take. */
const CALL_TIMEOUT_MS = 30_000;
const DISABLED_STATE = "mods.disabled";
/** How long the human has to answer a card asking to load a draft, like any approval. */
const LOAD_APPROVAL_TTL_MS = 10 * 60_000;
/** A load is reported once the watcher has reloaded the mod; past this, it's reloaded directly. */
const LOAD_SYNC_MS = 2000;
/** How long a load waits for the window to say whether the new ui.js loaded. */
const UI_REPORT_MS = 5000;
/** Diff lines a card shows before it points to the draft's folder for the rest. */
const CARD_LINES = 400;
const SCRIPT = /\.m?js$/u;
/** load_mod takes the folder's name; a bot may well write it as a path. */
const MODS_PREFIX = /^mods\//u;
const TRAILING_SLASH = /\/$/u;
/** A watcher event without a file name means "something changed somewhere". */
const EVERYTHING = "";

type Handlers = {
  [E in keyof ModEvents]: ((event: ModEvents[E]) => unknown)[];
};

/** A tool as it's kept: its input is whatever the model sent. */
type KeptTool = Omit<ModTool, "run"> & {
  run: (input: Record<string, unknown>, ctx: ToolContext) => unknown;
};

type Handle = (input: unknown, ctx: CommandContext) => unknown;

/** One loaded version of a mod: what its setup added, and how to undo it. */
type Version = {
  setup: Setup;
  tools: Map<string, KeptTool>;
  commands: Map<string, ModCommand>;
  panels: Map<string, ModPanel>;
  handles: Map<string, Handle>;
  handlers: Handlers;
  cleanup: (() => unknown) | null;
  startedAt: number;
  /** False once it's replaced or stopped. Its ngb then does nothing, so leftover timers go quiet. */
  live: boolean;
  /** Aborts when it stops, so a tool approval it asked for can't run once it's gone. */
  stopped: AbortController;
};

type Mod = {
  folder: string;
  manifest: Manifest | null;
  running: Version | null;
  /** Why the latest version of main.js (or mod.json) didn't load. */
  error: string | null;
  /** The ui.js the window should run (`version` changes with each save), and what it said of it. */
  ui: {
    version: number;
    ok: boolean | null;
    error: string | null;
    slots: string[];
    replaces: string[];
  } | null;
  runtimeError: { in: string; error: string; at: string } | null;
};

type Deps = Pick<Services, "store" | "chat" | "approvals" | "emit">;

type Hooks = {
  home: string;
  /** Where bots' drafts of mods and theme.css wait for the human's OK (outside every bot's folder). */
  drafts: string;
  /** Load no mods and no theme.css. */
  safeMode: boolean;
  version: string;
  /** Sends a message as the human, as the composer does. */
  send: (conversationId: string, text: string) => void;
  notify: (title: string, body: string) => void;
  /** The chat on screen, which commands are run from. */
  viewing: () => string | null;
  /** Mods, or their commands, changed (the Mods menu follows). */
  changed: () => void;
};

/** Watcher paths inside a mod that never reload it: its status, hidden files, packages. */
const ignoredPath = (inside: string[]) =>
  (inside.length === 1 && inside[0] === "status.json") ||
  inside.some((part) => part.startsWith(".") || part === "node_modules");

export function createMods(deps: Deps, hooks: Hooks) {
  const { store, chat, approvals, emit } = deps;
  const { home, safeMode } = hooks;
  const modsDir = join(home, "mods");
  // Set once the folder exists. Node names module files by their real path, so this is too.
  let modsUrl = pathToFileURL(`${modsDir}${sep}`).href;
  const mods = new Map<string, Mod>();
  let loads = 0;
  let statusWrites = 0;
  let themeCss = "";
  let feed: ReturnType<typeof createEventFeed> | null = null;
  const drafts = createDrafts({ home, dir: hooks.drafts });
  /** Loads that wait for the watcher to reload their mod: a reload that starts after `after` settles one. */
  let syncsStarted = 0;
  const syncWaiters = new Set<{
    folder: string;
    after: number;
    done: () => void;
  }>();
  /** Called after anything about mods changes, for a load waiting on the window's report. */
  const changeWaiters = new Set<() => void>();

  const folderUrl = (folder: string) => `${modsUrl}${folder}`;
  const disabled = () => new Set(store.readState<string[]>(DISABLED_STATE));
  const isEnabled = (folder: string) => !disabled().has(folder);

  const info = (): ModsInfo => {
    const sorted = [...mods.values()].sort((a, b) =>
      a.folder.localeCompare(b.folder)
    );
    return {
      home: home.startsWith(`${homedir()}${sep}`)
        ? `~${home.slice(homedir().length)}`
        : home,
      safeMode,
      mods: sorted.map((mod) => ({
        folder: mod.folder,
        name: mod.manifest?.name ?? mod.folder,
        description: mod.manifest?.description ?? "",
        enabled: isEnabled(mod.folder),
        loadedAt: mod.running?.startedAt ?? null,
        error: mod.error,
        ui: mod.ui?.version ?? null,
        uiError: mod.ui?.error ?? null,
        runtimeError: mod.runtimeError
          ? `${mod.runtimeError.in}: ${mod.runtimeError.error}`
          : null,
        tools: mod.running?.tools.size ?? 0,
        commands: mod.running?.commands.size ?? 0,
        panels: mod.running?.panels.size ?? 0,
        windowPlaces: mod.ui ? mod.ui.slots.length + mod.ui.replaces.length : 0,
      })),
      panels: sorted.flatMap((mod) =>
        [...(mod.running?.panels.values() ?? [])].map((panel) => ({
          mod: mod.folder,
          modName: mod.manifest?.name ?? mod.folder,
          id: panel.id,
          title: panel.title,
        }))
      ),
    };
  };

  const changed = () => {
    emit("mods", info());
    hooks.changed();
    for (const waiter of changeWaiters) {
      waiter();
    }
  };

  async function writeStatus(mod: Mod) {
    const status = modStatus({
      error: mod.error,
      enabled: isEnabled(mod.folder),
      running: mod.running && {
        tools: [...mod.running.tools.keys()],
        commands: [...mod.running.commands.keys()],
        panels: [...mod.running.panels.keys()],
        handles: [...mod.running.handles.keys()],
      },
      ui: mod.ui,
      runtimeError: mod.runtimeError,
      now: new Date(),
    });
    // Written whole and swapped in, so an agent reading it never sees half a
    // file. The temporary name is hidden, which the watcher skips.
    const dir = join(modsDir, mod.folder);
    statusWrites += 1;
    const draft = join(dir, `.status.json.${statusWrites}`);
    try {
      await writeFile(draft, `${JSON.stringify(status, null, 2)}\n`);
      await rename(draft, join(dir, "status.json"));
    } catch (error) {
      log.error("mods", `Couldn't write ${mod.folder}/status.json`, error);
    }
  }

  /** A handler, command or panel threw while running: say so where the person and agents look. */
  function recordFailure(mod: Mod, where: string, error: unknown) {
    const message = describeModError(error, folderUrl(mod.folder));
    log.warn("mods", `${mod.folder}: ${where} failed: ${message}`);
    mod.runtimeError = {
      in: where,
      error: message,
      at: new Date().toISOString(),
    };
    void writeStatus(mod);
    changed();
    return message;
  }

  const lookUpBot = (ref: string) => {
    const bot = findBot(store.bots.all(), ref);
    if (!bot) {
      throw new Error(
        `No bot named "${ref}". Bots: ${
          store.bots
            .all()
            .map(({ name }) => name)
            .join(", ") || "none"
        }.`
      );
    }
    return bot;
  };

  /** The `ngb` one version of a mod is handed. */
  function createNgb(
    folder: string,
    version: Version,
    setupDone: () => boolean
  ): Ngb {
    const duringSetup = (call: string) => {
      if (setupDone()) {
        throw new Error(`${call} can only be called while setup runs`);
      }
    };
    const addTool = <Input extends Record<string, unknown>>(
      definition: ModTool<Input>
    ) => {
      duringSetup("ngb.tool");
      const error = toolError(folder, definition, [...version.tools.keys()]);
      if (error) {
        throw new Error(error);
      }
      version.tools.set(toolName(folder, definition.name), {
        ...definition,
        // Input is the mod's reading of its own schema; the model fills it in.
        run: (input, ctx) => definition.run(input as Input, ctx),
      });
    };
    return {
      mod: folder,
      dataDir: join(home, "data", folder),
      tool: addTool,
      command(definition) {
        duringSetup("ngb.command");
        const error = entryError(
          "command",
          definition,
          { name: "run", value: definition.run },
          [...version.commands.keys()]
        );
        if (error) {
          throw new Error(error);
        }
        version.commands.set(definition.id, definition);
      },
      panel(definition) {
        duringSetup("ngb.panel");
        const error = entryError(
          "panel",
          definition,
          { name: "render", value: definition.render },
          [...version.panels.keys()]
        );
        if (error) {
          throw new Error(error);
        }
        version.panels.set(definition.id, definition);
      },
      handle(name, handler) {
        duringSetup("ngb.handle");
        const error = entryError(
          "handle",
          { id: name },
          { name: "handler", value: handler },
          [...version.handles.keys()]
        );
        if (error) {
          throw new Error(error);
        }
        version.handles.set(name, handler);
      },
      on(event, handler) {
        duringSetup("ngb.on");
        if (!(MOD_EVENTS as readonly string[]).includes(event)) {
          throw new Error(
            `ngb.on: there's no "${event}" event (there are ${MOD_EVENTS.join(", ")})`
          );
        }
        if (typeof handler !== "function") {
          throw new Error(`ngb.on "${event}": the handler must be a function`);
        }
        version.handlers[event].push(handler);
      },
      bots: () => {
        const projects = store.projects.all();
        return store.bots.all().map((bot) => modBot(bot, projects));
      },
      post({ bot, text, detail }) {
        if (!version.live) {
          return;
        }
        chat.post({
          kind: "event",
          conversationId: directConversationId(lookUpBot(bot).id),
          botId: null,
          icon: "mod",
          text: String(text),
          ...(detail ? { detail: String(detail) } : {}),
        });
      },
      ask({ bot, text }) {
        if (version.live) {
          hooks.send(directConversationId(lookUpBot(bot).id), String(text));
        }
      },
      notify({ title, body }) {
        if (version.live) {
          hooks.notify(String(title), body ? String(body) : "");
        }
      },
    };
  }

  /** Runs a version's setup. Throws (and leaves nothing live) if setup does. */
  async function start(folder: string, setup: Setup): Promise<Version> {
    const version: Version = {
      setup,
      tools: new Map(),
      commands: new Map(),
      panels: new Map(),
      handles: new Map(),
      handlers: { message: [], "task-ready": [], "turn-end": [] },
      cleanup: null,
      startedAt: Date.now(),
      live: true,
      stopped: new AbortController(),
    };
    let done = false;
    try {
      await mkdir(join(home, "data", folder), { recursive: true });
      const cleanup = await timeout(
        Promise.resolve(setup(createNgb(folder, version, () => done))),
        SETUP_TIMEOUT_MS,
        "setup"
      );
      if (cleanup !== undefined && typeof cleanup !== "function") {
        throw new Error(
          "setup must return nothing or a cleanup function, not " +
            typeof cleanup
        );
      }
      version.cleanup = cleanup ?? null;
      return version;
    } catch (error) {
      version.live = false;
      version.stopped.abort();
      throw error;
    } finally {
      done = true;
    }
  }

  async function stopVersion(mod: Mod, version: Version) {
    version.live = false;
    version.stopped.abort();
    if (!version.cleanup) {
      return;
    }
    try {
      await timeout(
        Promise.resolve(version.cleanup()),
        CLEANUP_TIMEOUT_MS,
        "cleanup"
      );
    } catch (error) {
      recordFailure(mod, "cleanup", error);
    }
  }

  /** Imports a fresh copy of main.js, or says why it can't. */
  async function importSetup(
    folder: string
  ): Promise<{ setup: Setup } | { error: string }> {
    const dir = join(modsDir, folder);
    try {
      loads += 1;
      const module: { default?: unknown } = await import(
        /* @vite-ignore */ `${modsUrl}${folder}/main.js?${VERSION_PARAM}=${loads}`
      );
      return typeof module.default === "function"
        ? { setup: module.default as Setup }
        : {
            error:
              "main.js must default-export its setup: export default function setup(ngb) { … }",
          };
    } catch (error) {
      const described = describeModError(error, folderUrl(folder));
      const at =
        error instanceof SyntaxError
          ? await syntaxErrorAt(dir, "main.js")
          : null;
      return { error: at ? `${described} (${at})` : described };
    }
  }

  async function readManifest(
    folder: string
  ): Promise<{ manifest: Manifest } | { error: string }> {
    let text: string;
    try {
      text = await readFile(join(modsDir, folder, "mod.json"), "utf8");
    } catch {
      return {
        error:
          'There\'s no mod.json. Add one like { "name": "Dice", "description": "Gives bots a dice roller." }',
      };
    }
    const parsed = parseManifest(text);
    return parsed.ok ? { manifest: parsed.manifest } : { error: parsed.error };
  }

  async function stopMain(mod: Mod) {
    if (mod.running) {
      await stopVersion(mod, mod.running);
      mod.running = null;
    }
  }

  /** Loads main.js afresh. A version that fails to import or set up leaves the last good one running. */
  async function loadMain(mod: Mod) {
    const { folder } = mod;
    if (!existsSync(join(modsDir, folder, "main.js"))) {
      // A mod can be all window (ui.js only).
      await stopMain(mod);
      mod.error = mod.ui
        ? null
        : "There's no main.js or ui.js. Add one whose default export is setup(ngb).";
      return;
    }
    const next = await importSetup(folder);
    if ("error" in next) {
      mod.error = next.error;
      log.warn("mods", `${folder} didn't load: ${next.error}`);
      return;
    }
    const previous = mod.running;
    if (previous) {
      await stopVersion(mod, previous);
    }
    mod.runtimeError = null;
    try {
      mod.running = await start(folder, next.setup);
      mod.error = null;
    } catch (error) {
      mod.error = describeModError(error, folderUrl(folder));
      log.warn("mods", `${folder}'s setup failed: ${mod.error}`);
      // Bring the last good version back.
      mod.running = previous
        ? await start(folder, previous.setup).catch((again: unknown) => {
            log.error("mods", `${folder}'s previous version failed too`, again);
            return null;
          })
        : null;
    }
  }

  /** The window loads each new version of ui.js and reports back (reportUi). */
  const nextUi = (mod: Mod): Mod["ui"] =>
    existsSync(join(modsDir, mod.folder, "ui.js"))
      ? {
          version: ++loads,
          ok: null,
          error: null,
          slots: mod.ui?.slots ?? [],
          replaces: mod.ui?.replaces ?? [],
        }
      : null;

  /** Brings one mod in line with its folder, then settles loads that were waiting on it. */
  async function sync(folder: string) {
    syncsStarted += 1;
    const started = syncsStarted;
    try {
      await syncFolder(folder);
    } finally {
      for (const waiter of syncWaiters) {
        if (waiter.folder === folder && waiter.after < started) {
          waiter.done();
        }
      }
    }
  }

  /** Brings one mod in line with its folder: loaded, reloaded, stopped or gone. */
  async function syncFolder(folder: string) {
    const dir = join(modsDir, folder);
    const mod: Mod = mods.get(folder) ?? {
      folder,
      manifest: null,
      running: null,
      error: null,
      ui: null,
      runtimeError: null,
    };
    if (
      !["mod.json", "main.js", "ui.js"].some((file) =>
        existsSync(join(dir, file))
      )
    ) {
      await stopMain(mod);
      if (mods.delete(folder)) {
        changed();
      }
      return;
    }
    mods.set(folder, mod);
    const manifest = await readManifest(folder);
    if ("manifest" in manifest) {
      mod.manifest = manifest.manifest;
    }
    if (safeMode) {
      return;
    }
    const named = folderError(folder);
    if (!isEnabled(folder)) {
      await stopMain(mod);
      mod.error = null;
      mod.ui = null;
      mod.runtimeError = null;
    } else if (named || "error" in manifest) {
      // What's running keeps running until the files make sense again.
      mod.error = named ?? ("error" in manifest ? manifest.error : null);
    } else {
      mod.ui = nextUi(mod);
      await loadMain(mod);
    }
    await writeStatus(mod);
  }

  // One load at a time, so a save during a reload can't interleave with it.
  let queue = Promise.resolve();
  const serially = (task: () => Promise<void>) => {
    queue = queue
      .then(task)
      .catch((error: unknown) =>
        log.error("mods", "Loading mods failed", error)
      );
    return queue;
  };

  const syncAll = () =>
    serially(async () => {
      const entries = await readdir(modsDir, { withFileTypes: true }).catch(
        () => []
      );
      const folders = new Set([
        ...entries
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .map((entry) => entry.name),
        ...mods.keys(),
      ]);
      for (const folder of folders) {
        // biome-ignore lint/performance/noAwaitInLoops: mods load one at a time, in order.
        await sync(folder);
      }
      changed();
    });

  const syncOne = (folder: string) =>
    serially(async () => {
      await sync(folder);
      changed();
    });

  function watchMods() {
    const pending = new Set<string>();
    let timer: NodeJS.Timeout | undefined;
    const flush = () => {
      const folders = [...pending];
      pending.clear();
      if (folders.includes(EVERYTHING)) {
        void syncAll();
        return;
      }
      for (const folder of folders) {
        void syncOne(folder);
      }
    };
    try {
      const watcher = watch(modsDir, { recursive: true }, (_event, name) => {
        const [folder = EVERYTHING, ...inside] = name ? name.split(sep) : [];
        if (folder.startsWith(".") || ignoredPath(inside)) {
          return;
        }
        pending.add(folder);
        clearTimeout(timer);
        // Editors save in bursts (a temp file, a rename); load once they're done.
        timer = setTimeout(flush, RELOAD_DEBOUNCE_MS);
      });
      watcher.on("error", (error) =>
        log.error("mods", "Stopped watching mods/", error)
      );
    } catch (error) {
      log.error("mods", "Couldn't watch mods/", error);
    }
  }

  const deliver: Deliver = (event, payload) => {
    for (const mod of mods.values()) {
      const version = mod.running;
      for (const handler of version?.handlers[event] ?? []) {
        // Later, so a handler that posts to a chat doesn't run inside the save that told it.
        setImmediate(() => {
          if (!version?.live) {
            return;
          }
          Promise.resolve()
            .then(() => handler(structuredClone(payload)))
            .catch((error: unknown) =>
              recordFailure(mod, `${event} handler`, error)
            );
        });
      }
    }
  };

  function commandContext(
    conversationId: string | null,
    botId: string | null
  ): CommandContext {
    const bots = store.bots.all();
    const conversation = conversationId
      ? store.conversations.get(conversationId)
      : undefined;
    const bot =
      (botId ? store.bots.get(botId) : undefined) ??
      (conversation ? store.bots.get(conversation.botIds[0] ?? "") : undefined);
    return {
      conversation: conversation ? modConversation(conversation, bots) : null,
      bot: bot ? modBot(bot, store.projects.all()) : null,
    };
  }

  async function callTool(
    mod: Mod,
    name: string,
    input: Record<string, unknown>,
    run: Run
  ) {
    // Looked up at call time: the mod may have reloaded since the turn began.
    const version = mods.get(mod.folder)?.running;
    const definition = version?.tools.get(name);
    if (!(version && definition)) {
      return "This tool is gone: its mod was changed or turned off.";
    }
    if (definition.approval === "ask") {
      const allowed = await approvals.request({
        botId: run.bot.id,
        conversationId: run.conversationId,
        // The card goes when this version does: approving it later must never
        // run a tool from a version that was replaced or turned off.
        signal: AbortSignal.any([run.signal, version.stopped.signal]),
        tool: name,
        title: `use ${definition.name} from the ${mod.manifest?.name ?? mod.folder} mod`,
        detail:
          Object.keys(input).length > 0
            ? JSON.stringify(input, null, 2)
            : "(no input)",
      });
      if (!version.live) {
        return `Nothing ran: the ${mod.manifest?.name ?? mod.folder} mod was changed or turned off while this waited for approval.`;
      }
      if (!allowed) {
        return "The human did not approve this. Don't retry it; find another way or ask them.";
      }
    }
    if (!version.live || run.signal.aborted) {
      return "Nothing ran: the turn stopped or the mod changed.";
    }
    const bots = store.bots.all();
    const conversation = store.conversations.get(run.conversationId);
    const output = await definition.run(input, {
      bot: modBot(run.bot, store.projects.all()),
      // A turn's chat outlives it only if the human deleted it mid-turn.
      conversation: modConversation(
        conversation ?? {
          id: run.conversationId,
          kind: "direct",
          name: null,
          botIds: [run.bot.id],
          pinned: false,
          unread: false,
          preview: "",
          updatedAt: Date.now(),
        },
        bots
      ),
      signal: run.signal,
    });
    return output ?? "Done.";
  }

  /** File URLs mod code may load from: mods/, and wherever a mod folder that's a link really is. */
  function modRoots(): string[] {
    try {
      const linked = readdirSync(modsDir, { withFileTypes: true })
        .filter((entry) => entry.isSymbolicLink())
        .flatMap((entry) => {
          try {
            return [
              pathToFileURL(`${realpathSync(join(modsDir, entry.name))}${sep}`)
                .href,
            ];
          } catch {
            return [];
          }
        });
      return [modsUrl, ...linked];
    } catch {
      return [modsUrl];
    }
  }

  /** The card's view of a draft: each file's diff, cut off past CARD_LINES lines in all. */
  function describeDraft(draft: Draft): DraftChanges {
    let room = CARD_LINES;
    let truncated = false;
    const files = draft.files.map((file) => {
      const { lines, added, removed } = diffLines(file.before, file.text);
      const shown = lines.slice(0, Math.max(0, room));
      room -= shown.length;
      truncated ||= shown.length < lines.length;
      return {
        path: file.path,
        isNew: file.before === null,
        added,
        removed,
        lines: shown,
      };
    });
    return { target: draft.target, files, truncated };
  }

  /** "mods/bell: mod.json (new), main.js (+2 -1)": the card's line in history and exports. */
  const summaryOf = (changes: DraftChanges) => {
    const files = changes.files
      .map(
        (file) =>
          `${file.path} (${file.isNew ? "new" : `+${file.added} -${file.removed}`})`
      )
      .join(", ");
    return changes.target === THEME
      ? files
      : `mods/${changes.target}: ${files}`;
  };

  /**
   * Whether a mod's draft is worth showing the human: it has a mod.json that
   * reads, code to run and no syntax errors (Node parses each file without
   * running it). Its name, or what to fix first.
   */
  async function checkDraft(
    draft: Draft
  ): Promise<{ name: string } | { error: string }> {
    const drafted = (path: string) =>
      draft.files.find((file) => file.path === path);
    const live = join(modsDir, draft.target);
    const manifest =
      drafted("mod.json")?.text ??
      (await readFile(join(live, "mod.json"), "utf8").catch(() => null));
    if (manifest === null) {
      return {
        error:
          'There\'s no mod.json. Add one like { "name": "Dice", "description": "Gives bots a dice roller." }',
      };
    }
    const parsed = parseManifest(manifest);
    if (!parsed.ok) {
      return { error: parsed.error };
    }
    if (
      !["main.js", "ui.js"].some(
        (entry) => drafted(entry) || existsSync(join(live, entry))
      )
    ) {
      return {
        error:
          "There's no main.js or ui.js. Add one whose default export is setup(ngb).",
      };
    }
    for (const file of draft.files.filter((each) => SCRIPT.test(each.path))) {
      // biome-ignore lint/performance/noAwaitInLoops: the first broken file is the answer.
      const error = await syntaxErrorIn(
        join(drafts.pathOf(draft.target), file.path),
        file.path
      );
      if (error) {
        return { error };
      }
    }
    return { name: parsed.manifest.name };
  }

  /** Shows the human what a draft changes and waits: "allow", "deny", or null if it expired or the turn stopped. */
  async function askToLoad(run: Run, title: string, changes: DraftChanges) {
    const item = chat.post({
      kind: "approval",
      conversationId: run.conversationId,
      botId: run.bot.id,
      tool: "load_mod",
      title,
      detail: summaryOf(changes),
      changes,
      status: "pending",
    } satisfies Omit<ApprovalItem, "id" | "createdAt">);
    const outcome = await waitFor<"once" | "always" | "deny">(item.id, {
      timeoutMs: LOAD_APPROVAL_TTL_MS,
      signal: run.signal,
    });
    const decision =
      outcome.status === "resolved"
        ? outcome.value === "deny"
          ? "deny"
          : "allow"
        : null;
    chat.update({
      ...item,
      status:
        decision === "allow"
          ? "allowed"
          : decision === "deny"
            ? "denied"
            : "expired",
    });
    return decision;
  }

  /** Resolves once a reload of `folder` that starts from now on has finished, or reloads it if none comes. */
  const nextSync = (folder: string) =>
    new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const waiter = {
        folder,
        after: syncsStarted,
        done: () => {
          clearTimeout(timer);
          syncWaiters.delete(waiter);
          resolve();
        },
      };
      syncWaiters.add(waiter);
      timer = setTimeout(() => {
        syncWaiters.delete(waiter);
        void syncOne(folder).then(resolve);
      }, LOAD_SYNC_MS);
    });

  /** Resolves once the window has said whether a mod's new ui.js loaded, or a few seconds pass. */
  const uiReported = (folder: string) =>
    new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const finish = () => {
        clearTimeout(timer);
        changeWaiters.delete(check);
        resolve();
      };
      const check = () => {
        if (mods.get(folder)?.ui?.ok !== null) {
          finish();
        }
      };
      timer = setTimeout(finish, UI_REPORT_MS);
      changeWaiters.add(check);
      check();
    });

  /** How a freshly approved version went, the way status.json would put it. */
  function loadReport(folder: string, name: string): string {
    const mod = mods.get(folder);
    if (safeMode) {
      return `Saved ${name}, but safe mode is on, so it loads once the app opens normally.`;
    }
    if (!mod) {
      return `${name} isn't in mods/ any more.`;
    }
    if (!isEnabled(folder)) {
      return `Saved ${name}, but it's turned off in Settings → Mods, so it isn't running.`;
    }
    const fix = "Fix it in your draft and call load_mod again.";
    if (mod.error) {
      return `${name} didn't load: ${mod.error}${mod.running ? " The previous version keeps running." : ""} ${fix}`;
    }
    const { running } = mod;
    const added = [
      ["tools", [...(running?.tools.keys() ?? [])]],
      ["commands", [...(running?.commands.keys() ?? [])]],
      ["panels", [...(running?.panels.keys() ?? [])]],
      [
        "window places",
        [...(mod.ui?.slots ?? []), ...(mod.ui?.replaces ?? [])],
      ],
    ] as const;
    const parts = added
      .filter(([, names]) => names.length > 0)
      .map(([what, names]) => `${what} ${names.join(", ")}`);
    const window =
      mod.ui?.ok === false
        ? ` But its ui.js didn't load: ${mod.ui.error}. ${fix}`
        : mod.ui?.ok === null
          ? " The window hasn't loaded its ui.js yet; read status.json in a moment."
          : "";
    return `Loaded ${name}${parts.length > 0 ? ` (${parts.join("; ")})` : ""}.${window}`;
  }

  /** load_mod: shows the human a draft, and on their OK writes exactly that version and loads it. */
  async function loadDraft(run: Run, requested: string): Promise<string> {
    const target = requested
      .trim()
      .replace(MODS_PREFIX, "")
      .replace(TRAILING_SLASH, "");
    const named = target === THEME ? null : folderError(target);
    if (named) {
      return named;
    }
    const where = target === THEME ? THEME : `mods/${target}`;
    const draft = await drafts.read(target);
    if (draft.files.length === 0) {
      return `There's nothing to load: you have no changes to ${where} waiting. What you write there stays a draft until load_mod loads it.`;
    }
    const checked =
      target === THEME ? { name: THEME } : await checkDraft(draft);
    if ("error" in checked) {
      return `${checked.error}\nFix it in your draft, then call load_mod again. The human hasn't been asked yet.`;
    }
    const title =
      target === THEME
        ? "change the app's theme"
        : `${existsSync(join(modsDir, target)) ? "change" : "add"} the ${checked.name} mod`;
    const decision = await askToLoad(run, title, describeDraft(draft));
    if (decision === "deny") {
      await drafts.discard(draft);
      return "The human didn't approve this version, so nothing changed and your draft of it is gone. Ask them what they'd like instead.";
    }
    if (decision === null) {
      return "Nothing changed: the human didn't answer before the card expired or the turn stopped. Your draft is kept; call load_mod again when they're ready.";
    }
    await drafts.promote(draft);
    if (target === THEME) {
      return safeMode
        ? "Saved theme.css, but safe mode is on, so it shows once the app opens normally."
        : "Applied theme.css.";
    }
    await nextSync(target);
    await uiReported(target);
    return loadReport(target, checked.name);
  }

  return {
    /** Writes the guide and types, reads theme.css, then loads the mods and watches for saves. */
    async start() {
      await prepareHome(home, hooks.version).catch((error: unknown) =>
        log.error("mods", `Couldn't set up ${home}`, error)
      );
      if (existsSync(modsDir)) {
        modsUrl = pathToFileURL(`${realpathSync(modsDir)}${sep}`).href;
      }
      // In safe mode it serves nothing, since no mod is loaded.
      serveModFiles(modsDir, (folder) => Boolean(mods.get(folder)?.ui));
      if (!safeMode) {
        themeCss = await readTheme(home);
        carryVersion(modRoots);
        feed = createEventFeed(store, deliver);
        watchTheme(home, (css) => {
          if (css !== themeCss) {
            themeCss = css;
            emit("themeCss", { css });
          }
        });
        watchMods();
      }
      void syncAll();
    },

    /** Feeds what main emits to the window into mod events. */
    observe<K extends keyof Events>(event: K, payload: Events[K]) {
      try {
        feed?.(event, payload);
      } catch (error) {
        log.error("mods", "A mod event failed", error);
      }
    },

    /** Every running mod's tools, for one bot's turn. */
    toolsFor(run: Run): ToolSet {
      const tools: ToolSet = {};
      // The bot that works in the home folder drafts mods and theme.css, and loads them through the human.
      if (run.bot.workspace === "home") {
        tools.load_mod = tool({
          description:
            "Load your changes to a mod, or to theme.css, once the human approves them. What you write under mods/ or to theme.css is a draft: you can read it back, but none of it runs or shows until this. It shows the human exactly what changed, waits for their OK, then loads it and tells you how that went (what status.json says). Until then the version they last approved keeps running. Call it once a change is complete; if they deny it, your draft is dropped.",
          inputSchema: z.object({
            mod: z
              .string()
              .describe('The mod\'s folder name, e.g. "dice", or "theme.css"'),
          }),
          execute: ({ mod }) => loadDraft(run, mod),
        });
      }
      for (const mod of mods.values()) {
        for (const [name, definition] of mod.running?.tools ?? []) {
          tools[name] = tool({
            description: definition.description,
            // Checked to be an object schema when the mod added it; the model API checks the rest.
            inputSchema: jsonSchema<Record<string, unknown>>(
              inputSchemaOf(definition.input) as JSONSchema7
            ),
            execute: (input) => callTool(mod, name, input, run),
          });
        }
      }
      return tools;
    },

    /** What the Mods menu lists: each running mod's commands. */
    menu: () =>
      [...mods.values()]
        .filter((mod) => (mod.running?.commands.size ?? 0) > 0)
        .sort((a, b) => a.folder.localeCompare(b.folder))
        .map((mod) => ({
          folder: mod.folder,
          commands: [...(mod.running?.commands.values() ?? [])].map(
            ({ id, title }) => ({ id, title })
          ),
        })),

    /** Runs a command for the chat on screen; `botId` is the bot whose panel ran it, if one did. */
    async runCommand(
      folder: string,
      id: string,
      botId: string | null
    ): Promise<{ ok: true } | { error: string }> {
      const mod = mods.get(folder);
      const command = mod?.running?.commands.get(id);
      if (!(mod && command)) {
        return { error: `There's no command "${id}" in the ${folder} mod.` };
      }
      try {
        await timeout(
          Promise.resolve(command.run(commandContext(hooks.viewing(), botId))),
          CALL_TIMEOUT_MS,
          `The ${id} command`
        );
        return { ok: true };
      } catch (error) {
        return { error: recordFailure(mod, `command ${id}`, error) };
      }
    },

    async renderPanel(
      folder: string,
      id: string,
      botId: string | null
    ): Promise<{ markdown: string } | { error: string }> {
      const mod = mods.get(folder);
      const panel = mod?.running?.panels.get(id);
      if (!(mod && panel)) {
        return {
          error: "This panel is gone: its mod was changed or turned off.",
        };
      }
      try {
        const markdown = await timeout(
          Promise.resolve(
            panel.render({ bot: commandContext(null, botId).bot })
          ),
          CALL_TIMEOUT_MS,
          `The ${id} panel`
        );
        return { markdown: String(markdown ?? "") };
      } catch (error) {
        return { error: recordFailure(mod, `panel ${id}`, error) };
      }
    },

    /** What the window said about a mod's ui.js: loaded, failed, or a component threw. */
    async reportUi(folder: string, report: ModUiReport) {
      const mod = mods.get(folder);
      if (!mod) {
        return;
      }
      if ("runtimeError" in report) {
        recordFailure(mod, report.in, report.runtimeError);
        return;
      }
      // A report on an older version than the folder holds now is stale.
      if (mod.ui?.version !== report.version) {
        return;
      }
      if (report.ok) {
        mod.ui = {
          ...mod.ui,
          ok: true,
          error: null,
          slots: report.slots,
          replaces: report.replaces,
        };
      } else {
        const at =
          report.error.startsWith("SyntaxError") && !report.error.endsWith(")")
            ? await syntaxErrorAt(join(modsDir, folder), "ui.js")
            : null;
        // A newer save may have loaded (and reported) while Node checked this one.
        if (mod.ui?.version !== report.version) {
          return;
        }
        mod.ui = {
          ...mod.ui,
          ok: false,
          error: at ? `${report.error} (${at})` : report.error,
        };
        log.warn("mods", `${folder}'s ui.js didn't load: ${mod.ui.error}`);
      }
      await writeStatus(mod);
      changed();
    },

    /** Runs a main.js handler for ui.js's ngb.call. */
    async call(
      folder: string,
      name: string,
      input: unknown
    ): Promise<{ ok: true; value: unknown } | { error: string }> {
      const mod = mods.get(folder);
      const handler = mod?.running?.handles.get(name);
      if (!(mod && handler)) {
        return {
          error: `The ${folder} mod's main.js has no ngb.handle("${name}").`,
        };
      }
      try {
        const value = await timeout(
          Promise.resolve(
            handler(input, commandContext(hooks.viewing(), null))
          ),
          CALL_TIMEOUT_MS,
          `ngb.call("${name}")`
        );
        return { ok: true, value };
      } catch (error) {
        return { error: recordFailure(mod, `handle ${name}`, error) };
      }
    },

    async setEnabled(folder: string, enabled: boolean) {
      const off = disabled();
      if (enabled) {
        off.delete(folder);
      } else {
        off.add(folder);
      }
      store.writeState(DISABLED_STATE, [...off]);
      await syncOne(folder);
    },

    reload: () => syncAll(),
    /** What a bot's file tools work with: drafts in place of the mod code and theme.css it writes. */
    filesFor: (workspace: Workspace) => drafts.view(workspace),
    /** A draft's folder (or theme.css), for "Show files" on its card. */
    draftPath: (target: string) => drafts.pathOf(target),
    info,
    themeCss: () => themeCss,
    modsDir,
  };
}

export type Mods = ReturnType<typeof createMods>;
