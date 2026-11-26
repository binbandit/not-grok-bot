import { execFile } from "node:child_process";
import { existsSync, realpathSync, watch } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { JSONSchema7, ToolSet } from "ai";
import { jsonSchema, tool } from "ai";
import type { Run } from "@/agent/tools";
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
import type { Deliver } from "@/mods/events";
import { createEventFeed } from "@/mods/events";
import { MOD_EVENTS } from "@/mods/guide";
import { prepareHome } from "@/mods/home";
import { serveModFiles } from "@/mods/protocol";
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
/** The query on a mod's module URLs that makes each load import it fresh. */
const VERSION_PARAM = "ngb-v";
const DISABLED_STATE = "mods.disabled";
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

const timeout = <T>(work: Promise<T>, ms: number, what: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} took longer than ${ms / 1000} seconds`)),
      ms
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/**
 * Node caches modules by URL, so main.js is imported with a version query
 * each load. This carries that query to the files it imports from its folder,
 * so they reload with it.
 */
function carryVersion(modsUrl: string) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      const parent = context.parentURL;
      if (
        !(parent?.startsWith(modsUrl) && resolved.url.startsWith(modsUrl)) ||
        resolved.url.includes("/node_modules/")
      ) {
        return resolved;
      }
      const version = new URL(parent).searchParams.get(VERSION_PARAM);
      if (!version) {
        return resolved;
      }
      const url = new URL(resolved.url);
      url.searchParams.set(VERSION_PARAM, version);
      return { ...resolved, url: url.href };
    },
  });
}

const CHECK_TIMEOUT_MS = 5000;
const CHECKED_LOCATION = /^(?<path>.+):(?<line>\d+)$/mu;

/**
 * Module loaders (Node's and the window's) leave a syntax error's file and
 * line off the error, so ask Node itself (`--check`) which of the mod's
 * top-level files is broken and where, `first` first: "main.js:4".
 */
async function syntaxErrorAt(
  dir: string,
  first: "main.js" | "ui.js"
): Promise<string | null> {
  const entries = await readdir(dir).catch(() => []);
  const files = [
    first,
    ...entries.filter((name) => name.endsWith(".js") && name !== first),
  ];
  for (const file of files) {
    // biome-ignore lint/performance/noAwaitInLoops: the first broken file is the answer.
    const output = await new Promise<string>((resolve) =>
      execFile(
        process.execPath,
        ["--check", join(dir, file)],
        {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          timeout: CHECK_TIMEOUT_MS,
        },
        (error, _stdout, stderr) => resolve(error ? stderr : "")
      )
    );
    const location = CHECKED_LOCATION.exec(output)?.groups;
    if (location) {
      return `${relative(realpathSync(dir), location.path ?? "") || file}:${location.line}`;
    }
  }
  return null;
}

/** Watcher paths inside a mod that never reload it: its status, hidden files, packages. */
const ignoredPath = (inside: string[]) =>
  (inside.length === 1 && inside[0] === "status.json") ||
  inside.some((part) => part.startsWith(".") || part === "node_modules");

export function createMods(deps: Deps, hooks: Hooks) {
  const { store, chat, approvals, emit } = deps;
  const { home, safeMode } = hooks;
  const modsDir = join(home, "mods");
  const themeFile = join(home, "theme.css");
  // Set once the folder exists. Node names module files by their real path, so this is too.
  let modsUrl = pathToFileURL(`${modsDir}${sep}`).href;
  const mods = new Map<string, Mod>();
  let loads = 0;
  let statusWrites = 0;
  let themeCss = "";
  let feed: ReturnType<typeof createEventFeed> | null = null;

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
      throw error;
    } finally {
      done = true;
    }
  }

  async function stopVersion(mod: Mod, version: Version) {
    version.live = false;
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

  /** Brings one mod in line with its folder: loaded, reloaded, stopped or gone. */
  async function sync(folder: string) {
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

  const readTheme = () => readFile(themeFile, "utf8").catch(() => "");

  function watchTheme() {
    let timer: NodeJS.Timeout | undefined;
    try {
      // The folder, not the file: editors often save by replacing the file.
      const watcher = watch(home, (_event, name) => {
        if (name !== "theme.css") {
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const css = await readTheme();
          if (css !== themeCss) {
            themeCss = css;
            emit("themeCss", { css });
          }
        }, RELOAD_DEBOUNCE_MS / 3);
      });
      watcher.on("error", (error) =>
        log.error("mods", "Stopped watching theme.css", error)
      );
    } catch (error) {
      log.error("mods", "Couldn't watch theme.css", error);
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
    const definition = mods.get(mod.folder)?.running?.tools.get(name);
    if (!definition) {
      return "This tool is gone: its mod was changed or turned off.";
    }
    if (definition.approval === "ask") {
      const allowed = await approvals.request({
        botId: run.bot.id,
        conversationId: run.conversationId,
        signal: run.signal,
        tool: name,
        title: `use ${definition.name} from the ${mod.manifest?.name ?? mod.folder} mod`,
        detail:
          Object.keys(input).length > 0
            ? JSON.stringify(input, null, 2)
            : "(no input)",
      });
      if (!allowed) {
        return "The human did not approve this. Don't retry it; find another way or ask them.";
      }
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
        themeCss = await readTheme();
        carryVersion(modsUrl);
        feed = createEventFeed(store, deliver);
        watchTheme();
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
    info,
    themeCss: () => themeCss,
    modsDir,
  };
}

export type Mods = ReturnType<typeof createMods>;
