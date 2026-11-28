import type { MenuItemConstructorOptions } from "electron";
import { app, powerSaveBlocker, shell } from "electron";
import type { Runner } from "@/agent/runner";
import { shouldStayAwake } from "@/always-on/awake";
import { createNeedsYou } from "@/always-on/needs-you";
import { createTray } from "@/always-on/tray";
import type { TeamState, TrayAction } from "@/always-on/tray-menu";
import { titleOf } from "@/search";
import type { Events, LoginItem } from "@/shared/api";
import type { Waiting } from "@/shared/types";
import type { Store } from "@/store";

// Teammates that keep working without the human minding the app: the Mac
// stays awake while they work, the app can open at login, and a menu bar item
// shows how the team is doing, with Pause and Resume for all of it.

/** How often keeping awake is looked at again, for routines coming due. */
const AWAKE_CHECK_MS = 60_000;
/** Bursts of changes (a streaming turn sends many) become one menu bar update. */
const REFRESH_MS = 150;
/** How far back each chat is read at launch for questions still waiting. */
const SEED_ITEMS = 40;
/** Set once the human has been told the bots keep working with the window closed. */
const CLOSE_HINT_KEY = "closeHintShown";
const LOGIN_ITEMS_SETTINGS =
  "x-apple.systempreferences:com.apple.LoginItems-Settings.extension";

type Observers = { [K in keyof Events]?: (payload: Events[K]) => void };

/** Whether macOS opens the app at login. It's the source of truth: the human can change it in System Settings too. */
function loginItem(): LoginItem {
  const { openAtLogin, status } = app.getLoginItemSettings();
  const needsApproval = status === "requires-approval";
  return { openAtLogin: openAtLogin || needsApproval, needsApproval };
}

/** Opened by macOS as the human logged in, so it starts in the menu bar without a window. */
export const openedAtLogin = () => app.getLoginItemSettings().wasOpenedAtLogin;

export function createAlwaysOn({
  store,
  runner,
  nextRoutineAt,
  background,
  showWindow,
  notify,
  menuChanged,
  waitingChanged,
}: {
  store: Store;
  runner: Runner;
  /** When the next routine is due, if one is scheduled. */
  nextRoutineAt: () => number | null;
  /** Runs for tests: no menu bar item. */
  background: boolean;
  /** Brings the window back, on a chat if given. */
  showWindow: (conversationId?: string) => void;
  notify: (title: string, body: string) => void;
  /** The app menu's Pause or Resume item needs redrawing. */
  menuChanged: () => void;
  /** Which chats wait on the human changed, for the window's sidebar. */
  waitingChanged: (waiting: Record<string, Waiting>) => void;
}) {
  const needsYou = createNeedsYou();
  for (const conversation of store.conversations.all()) {
    needsYou.observe(store.items.recent(conversation.id, SEED_ITEMS));
  }

  const act = (action: TrayAction) => {
    switch (action.kind) {
      case "open":
        showWindow(action.conversationId);
        break;
      case "pause":
        runner.setPaused(true);
        break;
      case "resume":
        runner.setPaused(false);
        break;
      case "quit":
        app.quit();
        break;
    }
  };
  const tray = background ? null : createTray(act);

  const workingBots = () =>
    new Set(Object.values(runner.working()).flat()).size;

  let blocker: number | null = null;
  function keepAwake() {
    const awake = shouldStayAwake({
      enabled: store.settings().keepAwake,
      working: workingBots(),
      paused: runner.paused(),
      nextRoutineAt: nextRoutineAt(),
      now: Date.now(),
    });
    if (awake && blocker === null) {
      // The screen may still sleep; the Mac keeps running.
      blocker = powerSaveBlocker.start("prevent-app-suspension");
    } else if (!awake && blocker !== null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
  }

  /** The chats that need the human now, most recently asked first. */
  function waitingChats() {
    // Clearing a chat deletes its items without an event, so check they're still there.
    const gone = needsYou
      .asks()
      .filter((ask) => !store.items.get(ask.itemId))
      .map((ask) => ask.itemId);
    needsYou.observe([], gone);
    return needsYou.chats();
  }

  /** Conversation id -> its latest ask, as the window shows it. */
  const waitingByChat = (): Record<string, Waiting> =>
    Object.fromEntries(
      waitingChats().map(({ conversationId, latest }) => [
        conversationId,
        { kind: latest.kind, text: latest.text },
      ])
    );

  function team(): TeamState {
    return {
      working: workingBots(),
      paused: runner.paused(),
      waiting: waitingChats().flatMap((chat) => {
        const conversation = store.conversations.get(chat.conversationId);
        return conversation
          ? [
              {
                conversationId: conversation.id,
                title: titleOf(store, conversation),
                text: chat.latest.text,
              },
            ]
          : [];
      }),
    };
  }

  /** What the window was last told waits on the human, to tell it only of changes. */
  let shownWaiting = "{}";
  const publishWaiting = () => {
    const waiting = waitingByChat();
    const shown = JSON.stringify(waiting);
    if (shown !== shownWaiting) {
      shownWaiting = shown;
      waitingChanged(waiting);
    }
  };

  let pending: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    pending ??= setTimeout(() => {
      pending = undefined;
      keepAwake();
      tray?.render(team());
      publishWaiting();
    }, REFRESH_MS);
  };
  refresh();
  const awakeCheck = setInterval(keepAwake, AWAKE_CHECK_MS);

  let quitting = false;
  app.on("before-quit", () => {
    quitting = true;
    clearInterval(awakeCheck);
    clearTimeout(pending);
    if (blocker !== null) {
      powerSaveBlocker.stop(blocker);
    }
    tray?.destroy();
  });

  const observers: Observers = {
    items: ({ upserts, removed }) => {
      if (needsYou.observe(upserts, removed)) {
        refresh();
      }
    },
    snapshot: ({ working, paused, settings, routines, conversations }) => {
      if (conversations) {
        needsYou.keepOnly(new Set(conversations.map(({ id }) => id)));
      }
      if (paused !== undefined) {
        menuChanged();
      }
      if (
        working ||
        paused !== undefined ||
        settings ||
        routines ||
        conversations
      ) {
        refresh();
      }
    },
  };

  return {
    /** Hears everything main tells the window. */
    observe<K extends keyof Events>(event: K, payload: Events[K]) {
      observers[event]?.(payload);
    },

    /** Pause or Resume, for the app menu: the menu bar item can hide behind the notch. */
    appMenuItems(): MenuItemConstructorOptions[] {
      const paused = runner.paused();
      return [
        {
          label: paused ? "Resume All Bots" : "Pause All Bots",
          click: () => runner.setPaused(!paused),
        },
      ];
    },

    /** The first time the window closes, says the bots carry on without it. */
    windowClosed() {
      if (background || quitting || store.readState<boolean>(CLOSE_HINT_KEY)) {
        return;
      }
      store.writeState(CLOSE_HINT_KEY, true);
      notify(
        "Your bots keep working",
        "Not Grok Bot is still running with the window closed. Open it again from the menu bar or the Dock."
      );
    },

    /** The chats that wait on the human, for the window's first snapshot. */
    waiting: waitingByChat,

    /** For the window, through the Api. */
    controls: {
      setPaused: (paused: boolean) => runner.setPaused(paused),
      loginItem,
      setOpenAtLogin: (open: boolean) => {
        app.setLoginItemSettings({ openAtLogin: open });
        return loginItem();
      },
      openLoginItemsSettings: () => shell.openExternal(LOGIN_ITEMS_SETTINGS),
    },
  };
}

export type AlwaysOn = ReturnType<typeof createAlwaysOn>;
