import { join } from "node:path";
import type { MenuItemConstructorOptions } from "electron";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Notification,
  nativeImage,
  nativeTheme,
  shell,
} from "electron";
import { createApprovals } from "@/agent/approvals";
import { createEngines } from "@/agent/engines";
import { createRunner } from "@/agent/runner";
import type { AlwaysOn } from "@/always-on";
import { createAlwaysOn, openedAtLogin } from "@/always-on";
import { createApi } from "@/api";
import {
  background,
  reveal,
  stayInBackground,
  windowOptions,
} from "@/background";
import { createChat } from "@/chat";
import { createScreens } from "@/computer/screens";
import { createTerminal } from "@/computer/terminal";
import type { Workspace } from "@/computer/workspace";
import { createWorkspace } from "@/computer/workspace";
import { createConnectors } from "@/connectors";
import { finishWipe } from "@/data";
import { createLocalHandlers } from "@/local-api/handlers";
import { serveLocalApi } from "@/local-api/server";
import { log, openLog } from "@/logs";
import { homeFolder, safeModeRequested } from "@/mods/home";
import { modsMenu } from "@/mods/menu";
import { keepWindowFilesToApp, registerModScheme } from "@/mods/protocol";
import { createMods } from "@/mods/runtime";
import { createProfile } from "@/profile";
import { createProjects } from "@/projects";
import { createRoutineWatch } from "@/routine-watch";
import { createScheduler } from "@/scheduler";
import type { Emit, Services } from "@/services";
import type { Handlers, MenuCommand } from "@/shared/api";
import { SOCKET_NAME } from "@/shared/local-api";
import { CLAUDE_BALANCED, onBalancedModel } from "@/shared/models";
import type { Bot, Conversation } from "@/shared/types";
import { useLoginShell } from "@/shell-env";
import type { Store } from "@/store";
import { openStore } from "@/store";
import { addTemplateWatches } from "@/teammates";

// Holding Option as the app opens means safe mode, so look at the keys first thing.
const safeModeCheck = safeModeRequested();
registerModScheme();
app.setName("Not Grok Bot");
// Tests (and anyone who wants a separate profile) can point the app at another data folder.
if (process.env.NGB_DATA_DIR) {
  app.setPath("userData", process.env.NGB_DATA_DIR);
}
stayInBackground();
finishWipe(app.getPath("userData"));
openLog(join(app.getPath("userData"), "logs"));
log.info(
  "app",
  `${app.name} ${app.getVersion()} starting (Electron ${process.versions.electron}, ${process.platform} ${process.getSystemVersion()} ${process.arch}). Data folder: ${app.getPath("userData")}`
);
// The monitor only listens, so Electron still shows its own error dialog.
process.on("uncaughtExceptionMonitor", (error) =>
  log.error("main", "Uncaught exception", error)
);
process.on("unhandledRejection", (reason) => {
  log.error("main", "Unhandled rejection", reason);
  console.error(reason);
});
app.on("render-process-gone", (_event, _contents, { reason, exitCode }) => {
  if (reason !== "clean-exit") {
    log.error("main", `A renderer went away (${reason}, exit ${exitCode})`);
  }
});
app.on("child-process-gone", (_event, { type, reason, exitCode }) => {
  if (reason !== "clean-exit") {
    log.error(
      "main",
      `A ${type} process went away (${reason}, exit ${exitCode})`
    );
  }
});

const ICON = join(import.meta.dirname, "../../resources/icon.png");
/** How often task bots are checked for merged work. */
const MERGE_CHECK_MS = 45_000;
let mainWindow: BrowserWindow | null = null;
let viewing: string | null = null;
/** A chat to open once a window that was just created has loaded. */
let pendingFocus: string | null = null;
/** Keeping awake, opening at login, the menu bar item, and pausing the team. */
let alwaysOn: AlwaysOn | null = null;

const emit: Emit = (event, payload) => {
  alwaysOn?.observe(event, payload);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(`ev:${event}`, payload);
  }
};

/** What a link may open outside the app. A file or another app's scheme could run something (a .command opens Terminal), so they open nothing. */
const LINK_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

function openLink(url: string) {
  if (URL.canParse(url) && LINK_PROTOCOLS.has(new URL(url).protocol)) {
    void shell.openExternal(url);
  }
}

/** The same page, give or take its #fragment (a reload, or the app's own routing). */
const sameDocument = (url: string, page: string) =>
  url.split("#")[0] === page.split("#")[0];

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    show: false,
    title: "Not Grok Bot",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#ffffff",
    icon: ICON,
    ...windowOptions,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow && reveal(mainWindow));
  mainWindow.on("closed", () => {
    mainWindow = null;
    viewing = null;
    alwaysOn?.windowClosed();
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
  // The window only ever shows the app's own page. Links in chat open in the
  // user's browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!sameDocument(url, mainWindow?.webContents.getURL() ?? "")) {
      event.preventDefault();
      openLink(url);
    }
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(
      join(import.meta.dirname, "../renderer/index.html")
    );
  }
}

/** Nothing survives a restart mid-wait: close out what the last session left open. */
function settleUnfinished(store: Store) {
  for (const item of store.items.unfinished()) {
    if (item.kind === "approval" || item.kind === "takeover") {
      store.items.put({ ...item, status: "expired" });
    } else if (item.kind === "bot" || item.kind === "thoughts") {
      store.items.put({ ...item, streaming: false });
    }
  }
}

/** Bots saved before subscriptions named their gateway model as a plain string. */
function migrateBotModels(store: Store) {
  for (const bot of store.bots.all()) {
    const saved: unknown = bot.model;
    if (typeof saved === "string") {
      store.bots.put({
        ...bot,
        model: saved ? { provider: "gateway", model: saved } : undefined,
      });
    }
  }
}

/** Where it's noted that Claude's default moved to the balanced model, so that happens once. */
const BALANCED_KEY = "onBalancedModel";

/**
 * Teams that started on Claude Code's own pick for the plan (Opus on Max)
 * move to the balanced model once, bots that copied it too. A pick made
 * after that, Opus included, is the human's and stays.
 */
function moveToBalancedModel(store: Store) {
  if (store.readState<boolean>(BALANCED_KEY)) {
    return;
  }
  const settings = onBalancedModel(store.settings());
  if (settings) {
    store.saveSettings(settings);
  }
  for (const bot of store.bots.all()) {
    if (bot.model?.provider === "claude" && bot.model.model === "default") {
      store.bots.put({
        ...bot,
        model: { ...bot.model, model: CLAUDE_BALANCED },
      });
    }
  }
  store.writeState(BALANCED_KEY, true);
}

/** How many chats ⌘1 to ⌘9 reach. */
const CHAT_SHORTCUTS = 9;

/** The native menu. Its shortcuts are the app's shortcuts; the renderer acts on the commands. */
function setMenu(
  modItems: MenuItemConstructorOptions[],
  teamItems: MenuItemConstructorOptions[]
) {
  const command = (name: MenuCommand) => () => emit("menu", { command: name });
  const isMac = process.platform === "darwin";
  // Like tab switching in Safari, ⌘1 to ⌘9 work without crowding the menu.
  const chatShortcuts = Array.from({ length: CHAT_SHORTCUTS }, (_, index) => ({
    label: `Chat ${index + 1}`,
    accelerator: `CmdOrCtrl+${index + 1}`,
    visible: false,
    acceleratorWorksWhenHidden: true,
    click: () => emit("menu", { command: "open-chat", index }),
  }));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac
        ? [
            {
              label: app.name,
              submenu: [
                { role: "about" as const },
                { type: "separator" as const },
                {
                  label: "Settings…",
                  accelerator: "CmdOrCtrl+,",
                  click: command("settings"),
                },
                { type: "separator" as const },
                ...teamItems,
                { type: "separator" as const },
                { role: "services" as const },
                { type: "separator" as const },
                { role: "hide" as const },
                { role: "hideOthers" as const },
                { role: "unhide" as const },
                { type: "separator" as const },
                { role: "quit" as const },
              ],
            },
          ]
        : []),
      {
        label: "File",
        submenu: [
          {
            label: "New Chat",
            accelerator: "CmdOrCtrl+N",
            click: command("new-chat"),
          },
          {
            label: "Add Project…",
            accelerator: "CmdOrCtrl+Shift+O",
            click: command("add-project"),
          },
          { type: "separator" },
          isMac ? { role: "close" } : { role: "quit" },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          {
            label: "Go To…",
            accelerator: "CmdOrCtrl+K",
            click: command("go-to"),
          },
          {
            label: "Search Messages",
            accelerator: "CmdOrCtrl+F",
            click: command("search"),
          },
          { type: "separator" },
          {
            label: "Details",
            accelerator: "CmdOrCtrl+I",
            click: command("details"),
          },
          {
            label: "Computer",
            accelerator: "CmdOrCtrl+Shift+C",
            click: command("computer"),
          },
          { type: "separator" },
          { role: "togglefullscreen" },
          ...(app.isPackaged
            ? []
            : [
                { type: "separator" as const },
                { role: "reload" as const },
                { role: "toggleDevTools" as const },
              ]),
        ],
      },
      { label: "Mods", submenu: modItems },
      {
        label: "Window",
        role: "window",
        submenu: [
          { role: "minimize" },
          ...(isMac ? [{ role: "zoom" as const }] : []),
          { type: "separator" },
          // ⌥⌘ keeps ↑ and ↓ free for moving through text in the composer.
          {
            label: "Previous Chat",
            accelerator: "CmdOrCtrl+Alt+Up",
            click: command("previous-chat"),
          },
          {
            label: "Next Chat",
            accelerator: "CmdOrCtrl+Alt+Down",
            click: command("next-chat"),
          },
          ...chatShortcuts,
          ...(isMac
            ? [{ type: "separator" as const }, { role: "front" as const }]
            : []),
        ],
      },
      {
        label: "Help",
        role: "help",
        submenu: [
          {
            label: "Keyboard Shortcuts",
            accelerator: "CmdOrCtrl+/",
            click: command("shortcuts"),
          },
        ],
      },
    ])
  );
}

/** The Dock counts chats with unread messages, like Messages; zero clears it. */
function showUnreadCount(conversations: Conversation[]) {
  app.setBadgeCount(conversations.filter(({ unread }) => unread).length);
}

/** Brings the window back (opening a new one if it was closed), on a chat if given. */
function showWindow(conversationId?: string) {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    reveal(mainWindow);
    if (conversationId) {
      emit("focusConversation", { conversationId });
    }
    return;
  }
  // A new window opens on the latest chat; this one follows once it has (see setViewing).
  pendingFocus = conversationId ?? null;
  createWindow();
}

/** A notification; clicking it shows the window, and the chat when there is one. */
function notify(conversationId: string | null, title: string, body: string) {
  if (background || !Notification.isSupported()) {
    return;
  }
  const notification = new Notification({ title, body: body.slice(0, 180) });
  notification.on("click", () => showWindow(conversationId ?? undefined));
  notification.show();
}

app.whenReady().then(async () => {
  // Never holds up launch: commands and the plans' apps wait for it if they come first.
  useLoginShell();
  // A packaged app's bundle carries its icon, and in the background there's no
  // Dock, so only a run from source sets it: that holds the start up ~85 ms.
  if (process.platform === "darwin" && !app.isPackaged && !background) {
    app.dock?.setIcon(nativeImage.createFromPath(ICON));
  }
  keepWindowFilesToApp(join(import.meta.dirname, "../renderer"));
  // Mods hear what the window hears (new messages, bots changing, turns ending), once they're set up.
  let observeForMods: Emit = () => undefined;
  const store = openStore(
    join(app.getPath("userData"), "not-grok-bot.db"),
    (event, payload) => {
      emit(event, payload);
      observeForMods(event, payload);
      // Every change to a chat goes out as a snapshot of all chats.
      if (event === "snapshot" && "conversations" in payload) {
        showUnreadCount(store.conversations.all());
      }
    }
  );
  showUnreadCount(store.conversations.all());
  const workspace = createWorkspace(join(app.getPath("userData"), "Computer"));
  await workspace.ensure();

  const applyTheme = () => {
    nativeTheme.themeSource = store.settings().theme;
  };
  applyTheme();

  const chat = createChat(store, {
    isViewing: (conversationId) =>
      conversationId === viewing &&
      (background || mainWindow?.isFocused() === true),
    // The runner below exists before any bot can post.
    isAwaited: (item) => runner.isAwaited(item),
    notify,
  });
  // A routine that watches something wakes its bot only when that changed.
  const routineWatch = createRoutineWatch({
    store,
    workspaceFor: (bot) => workspaceFor(bot),
    wake: (routine) => runner.runRoutine(routine),
    isIdle: (botId) => runner.isIdle(botId),
  });
  const scheduler = createScheduler(store, (routine) =>
    routineWatch.due(routine)
  );
  const screens = createScreens(emit, join(workspace.root, "downloads"));
  const syncRoutines = () => scheduler.sync();
  const approvals = createApprovals(store, chat);
  const home = homeFolder();
  const safeMode = await safeModeCheck;
  const mods = createMods(
    { store, chat, approvals, emit },
    {
      home,
      drafts: join(app.getPath("userData"), "Mod drafts"),
      safeMode,
      version: app.getVersion(),
      send: (conversationId, text) => {
        chat.post({ kind: "user", conversationId, text, attachments: [] });
        runner.onUserMessage(conversationId, text);
      },
      notify: (title, body) => notify(null, title, body),
      viewing: () => viewing,
      changed: () => setModsMenu(),
    }
  );
  const setModsMenu = () =>
    setMenu(
      modsMenu(mods, {
        safeMode,
        openSettings: () => emit("menu", { command: "mod-settings" }),
        failed: (error) => notify(null, "A mod's command failed", error),
      }),
      alwaysOn?.appMenuItems() ?? []
    );
  setModsMenu();
  observeForMods = (event, payload) => mods.observe(event, payload);

  // Task bots work in their worktree, a chief in its repo, the Modder in the home folder,
  // everyone else on the shared computer.
  const workspaces = new Map<string, Workspace>([[workspace.root, workspace]]);
  const workspaceFor = (bot: Bot) => {
    const root =
      (bot.workspace === "home" ? home : undefined) ??
      bot.task?.worktreePath ??
      (bot.projectId
        ? store.projects.get(bot.projectId)?.repoPath
        : undefined) ??
      workspace.root;
    const existing = workspaces.get(root);
    if (existing) {
      return existing;
    }
    const created = createWorkspace(root);
    workspaces.set(root, created);
    return created;
  };

  const terminal = createTerminal((entry) => emit("terminal", entry));
  const services: Services = {
    store,
    chat,
    emit: (event, payload) => {
      emit(event, payload);
      observeForMods(event, payload);
    },
    workspace,
    screens,
    terminal,
    connectors: createConnectors(store),
    approvals,
    mods,
    engines: createEngines(
      store,
      {
        codex: join(app.getPath("userData"), "Codex"),
        copilot: join(app.getPath("userData"), "Copilot"),
      },
      app.getVersion()
    ),
    syncRoutines,
    workspaceFor,
    projects: createProjects(
      { store, chat, screens, syncRoutines, terminal },
      join(app.getPath("userData"), "Worktrees"),
      {
        stopBot: (botId) => runner.stopBot(botId),
        wake: (botId, trigger) => runner.wake(botId, trigger),
        isIdle: (botId) => runner.isIdle(botId),
      }
    ),
    profile: createProfile({
      dir: join(app.getPath("userData"), "Profile"),
      store,
      emit,
    }),
  };
  const runner = createRunner(services);
  await mods.start();
  const mergeWatch = setInterval(
    () => void services.projects.checkMerges(),
    MERGE_CHECK_MS
  );
  scheduler.sync();
  settleUnfinished(store);
  migrateBotModels(store);
  moveToBalancedModel(store);
  addTemplateWatches(store);
  runner.resumeUnfinished();
  alwaysOn = createAlwaysOn({
    store,
    runner,
    nextRoutineAt: () => scheduler.nextDue(),
    background,
    showWindow,
    notify: (title, body) => notify(null, title, body),
    menuChanged: () => setModsMenu(),
    waitingChanged: (waiting) => emit("snapshot", { waiting }),
  });
  setModsMenu();

  const api = createApi(services, runner, {
    setViewing: (conversationId) => {
      viewing = conversationId;
      if (pendingFocus) {
        emit("focusConversation", { conversationId: pendingFocus });
        pendingFocus = null;
      }
    },
    applyTheme,
    waiting: alwaysOn.waiting,
    alwaysOn: alwaysOn.controls,
  });
  for (const [method, handler] of Object.entries(api) as [
    keyof Handlers,
    (...args: unknown[]) => unknown,
  ][]) {
    ipcMain.handle(`api:${method}`, (_event, ...args: unknown[]) =>
      handler(...args)
    );
  }

  // `ngb` in a terminal, scripts and other agents reach the bots through this socket.
  const localApi = serveLocalApi(
    join(app.getPath("userData"), SOCKET_NAME),
    createLocalHandlers(services, runner)
  );

  app.on("before-quit", () => {
    localApi.close();
    clearInterval(mergeWatch);
    runner.stopAll();
    scheduler.stop();
    services.screens.closeAll();
    services.terminal.killAll();
    void services.connectors.closeAll();
    services.engines.codex.close();
    services.engines.copilot.close();
  });
  // Bots keep working with the window closed; clicking the dock icon brings it back.
  app.on("activate", () => {
    if (!mainWindow) {
      createWindow();
    }
  });

  // Opened at login, the app starts in the menu bar and the bots get on with it.
  if (background || !openedAtLogin() || !store.settings().onboarded) {
    createWindow();
  }
  void services.profile.refresh();
});
