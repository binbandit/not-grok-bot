import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { NativeImage } from "electron";
import { BrowserWindow, session as electronSession } from "electron";
import type { PageSnapshot } from "@/computer/page-script";
import {
  describePointScript,
  locateScript,
  SELECT_FOCUSED_SCRIPT,
  SNAPSHOT_SCRIPT,
} from "@/computer/page-script";
import { isWebUrl, toUrl } from "@/computer/url";
import { uniquePath } from "@/computer/workspace";
import type { Events, ScreenInput } from "@/shared/api";
import type { ScreenInfo } from "@/shared/types";

// Every bot gets its own screen on the shared computer: an offscreen Chromium
// window. All screens share one persistent session, so a login done once (by a
// bot or by you during a takeover) works for every bot, just like one computer.

export const SCREEN_WIDTH = 1280;
export const SCREEN_HEIGHT = 800;
/** How wide a bot's screenshot is: about a third fewer image tokens than the full screen. */
const SHOT_WIDTH = 1024;
const PARTITION = "persist:computer";
const ELECTRON_TOKEN = / Electron\/\S+/u;
const APP_TOKEN = / not-grok-bot\/\S+/iu;
const WATCHED_FPS = 15;
const IDLE_FPS = 1;

type Emit = <K extends keyof Events>(event: K, payload: Events[K]) => void;

type Screen = {
  botId: string;
  window: BrowserWindow;
  controlledBy: "bot" | "user";
  working: number;
  lastFrame: NativeImage | null;
  recording: string[] | null;
  typed: string;
  /** Keys typed before the page had focus, replayed in order once it does. */
  pendingKeys: Electron.KeyboardInputEvent[] | null;
};

/** How long to wait for an offscreen page to take focus before replaying keys anyway. */
const FOCUS_SETTLE_MS = 150;

const START_PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html><head><title>New Tab</title><style>
  body{margin:0;height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#fafafa;color:#1c1c1e}
  form{display:flex;flex-direction:column;align-items:center;gap:20px;width:min(560px,80vw)}
  h1{font-weight:600;font-size:28px;margin:0;letter-spacing:-.02em}
  input{width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:14px 20px;border-radius:999px;border:1px solid #ddd;background:#fff;outline:none}
</style></head><body><form action="https://search.brave.com/search" method="get">
  <h1>Search the web</h1><input name="q" placeholder="Search or type a URL" autofocus>
</form></body></html>`)}`;

const KEY_ALIASES: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  escape: "Escape",
  esc: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  space: "Space",
};

export function createScreens(emit: Emit, downloadsDir: string) {
  const screens = new Map<string, Screen>();
  let watched: string | null = null;
  // Once the app starts quitting, nothing may open a new window (it would keep the app alive).
  let shutDown = false;

  const computerSession = electronSession.fromPartition(PARTITION);
  // Sites treat the screens as regular Chrome rather than an embedded app.
  computerSession.setUserAgent(
    computerSession
      .getUserAgent()
      .replace(ELECTRON_TOKEN, "")
      .replace(APP_TOKEN, "")
  );
  // Nothing on the shared computer's browser may load local files.
  computerSession.webRequest.onBeforeRequest(
    { urls: ["file:///*"] },
    (_details, callback) => callback({ cancel: true })
  );
  computerSession.on("will-download", (_event, item) => {
    item.setSavePath(uniquePath(join(downloadsDir, item.getFilename())));
  });

  const info = (screen: Screen): ScreenInfo => ({
    botId: screen.botId,
    url: screen.window.webContents.getURL().startsWith("data:")
      ? ""
      : screen.window.webContents.getURL(),
    title: screen.window.webContents.getTitle(),
    controlledBy: screen.controlledBy,
    working: screen.working > 0,
  });
  const announce = (screen: Screen) => emit("screen", info(screen));

  function open(botId: string): Screen {
    const existing = screens.get(botId);
    if (existing && !existing.window.isDestroyed()) {
      return existing;
    }
    if (shutDown) {
      throw new Error("The computer is shutting down.");
    }
    const window = new BrowserWindow({
      show: false,
      width: SCREEN_WIDTH,
      height: SCREEN_HEIGHT,
      webPreferences: {
        offscreen: true,
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    const screen: Screen = {
      botId,
      window,
      controlledBy: "bot",
      working: 0,
      lastFrame: null,
      recording: null,
      typed: "",
      pendingKeys: null,
    };
    screens.set(botId, screen);

    const contents = window.webContents;
    contents.setFrameRate(watched === botId ? WATCHED_FPS : IDLE_FPS);
    contents.on("paint", (_event, _dirty, image) => {
      screen.lastFrame = image;
      if (watched === botId) {
        const size = image.getSize();
        emit("frame", {
          botId,
          jpeg: image.toJPEG(75),
          width: size.width,
          height: size.height,
        });
      }
    });
    // Popups open in the same screen; a bot has one browser window.
    contents.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url)) {
        void contents.loadURL(url).catch(() => undefined);
      }
      return { action: "deny" };
    });
    // Pages can't steer a screen to local files or browser internals either.
    contents.on("will-navigate", (event, url) => {
      if (!isWebUrl(url)) {
        event.preventDefault();
      }
    });
    contents.on("did-navigate", (_event, url) => {
      if (screen.recording && screen.controlledBy === "user") {
        flushTyping(screen);
        screen.recording.push(`Navigated to ${url}`);
      }
      announce(screen);
    });
    contents.on("did-navigate-in-page", () => announce(screen));
    contents.on("page-title-updated", () => announce(screen));
    window.on("closed", () => screens.delete(botId));
    void contents.loadURL(START_PAGE);
    return screen;
  }

  const contentsOf = (botId: string) => open(botId).window.webContents;

  async function settle(botId: string) {
    const contents = contentsOf(botId);
    await delay(300);
    if (contents.isLoading()) {
      await Promise.race([once(contents, "did-stop-loading"), delay(12_000)]);
    }
    await delay(150);
  }

  /** Wraps a bot action so the view shows "Working" and the user's control is respected. */
  async function act<T>(
    botId: string,
    action: (screen: Screen) => Promise<T>
  ): Promise<T> {
    const screen = open(botId);
    if (screen.controlledBy === "user") {
      throw new Error(
        "You (the human) are controlling this screen right now. Wait until they hand control back."
      );
    }
    screen.working++;
    announce(screen);
    try {
      return await action(screen);
    } finally {
      screen.working--;
      announce(screen);
    }
  }

  const sendKey = (
    contents: Electron.WebContents,
    keyCode: string,
    modifiers: ScreenModifiers = []
  ) => {
    contents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    if (keyCode.length === 1 || keyCode === "Enter") {
      contents.sendInputEvent({
        type: "char",
        keyCode: keyCode === "Enter" ? "\r" : keyCode,
        modifiers,
      });
    }
    contents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };

  async function clickAt(contents: Electron.WebContents, x: number, y: number) {
    contents.sendInputEvent({ type: "mouseMove", x, y });
    contents.sendInputEvent({
      type: "mouseDown",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await delay(40);
    contents.sendInputEvent({
      type: "mouseUp",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  async function locate(contents: Electron.WebContents, ref: string) {
    const point = (await contents.executeJavaScript(locateScript(ref))) as {
      x: number;
      y: number;
    } | null;
    if (!point) {
      throw new Error(
        `Element ${ref} is no longer on the page. Take a new snapshot.`
      );
    }
    await delay(120);
    return point;
  }

  /**
   * An offscreen page takes a moment to gain focus, and keys sent before then
   * vanish. Until it reports focus, hold keys and replay them in order.
   */
  function typeKey(screen: Screen, event: Electron.KeyboardInputEvent) {
    const contents = screen.window.webContents;
    if (!screen.pendingKeys && contents.isFocused()) {
      contents.sendInputEvent(event);
      return;
    }
    if (!screen.pendingKeys) {
      screen.pendingKeys = [];
      // Whichever comes first, focus or the timeout, replays once. The screen
      // may have closed by then (the bot removed, the app quitting): its keys go.
      const replay = () => {
        clearTimeout(timer);
        const keys = screen.pendingKeys ?? [];
        screen.pendingKeys = null;
        if (contents.isDestroyed()) {
          return;
        }
        contents.off("focus", replay);
        for (const key of keys) {
          contents.sendInputEvent(key);
        }
      };
      const timer = setTimeout(replay, FOCUS_SETTLE_MS);
      contents.once("focus", replay);
      contents.focus();
    }
    screen.pendingKeys.push(event);
  }

  function flushTyping(screen: Screen) {
    if (screen.recording && screen.typed) {
      screen.recording.push(`Typed "${screen.typed}"`);
    }
    screen.typed = "";
  }

  return {
    info: (botId: string) => info(open(botId)),

    navigate: (botId: string, url: string) =>
      act(botId, async ({ window }) => {
        await window.webContents.loadURL(toUrl(url)).catch((error: Error) => {
          // Redirects abort the original load; that is fine.
          if (!error.message.includes("ERR_ABORTED")) {
            throw error;
          }
        });
        await settle(botId);
      }),

    snapshot: (botId: string) =>
      act(
        botId,
        async ({ window }) =>
          (await window.webContents.executeJavaScript(
            SNAPSHOT_SCRIPT
          )) as PageSnapshot
      ),

    click: (botId: string, ref: string) =>
      act(botId, async ({ window }) => {
        const { x, y } = await locate(window.webContents, ref);
        await clickAt(window.webContents, x, y);
        await settle(botId);
      }),

    type: (botId: string, ref: string, text: string, submit: boolean) =>
      act(botId, async ({ window }) => {
        const contents = window.webContents;
        const { x, y } = await locate(contents, ref);
        await clickAt(contents, x, y);
        await contents.executeJavaScript(SELECT_FOCUSED_SCRIPT);
        await contents.insertText(text);
        if (submit) {
          sendKey(contents, "Enter");
        }
        await settle(botId);
      }),

    press: (botId: string, key: string) =>
      act(botId, async ({ window }) => {
        sendKey(window.webContents, KEY_ALIASES[key.toLowerCase()] ?? key);
        await settle(botId);
      }),

    scroll: (botId: string, direction: "up" | "down") =>
      act(botId, async ({ window }) => {
        const deltaY =
          direction === "down" ? -SCREEN_HEIGHT * 0.8 : SCREEN_HEIGHT * 0.8;
        window.webContents.sendInputEvent({
          type: "mouseWheel",
          x: SCREEN_WIDTH / 2,
          y: SCREEN_HEIGHT / 2,
          deltaX: 0,
          deltaY,
        });
        await delay(400);
      }),

    back: (botId: string) =>
      act(botId, async ({ window }) => {
        if (window.webContents.navigationHistory.canGoBack()) {
          window.webContents.navigationHistory.goBack();
          await settle(botId);
        }
      }),

    screenshot: (botId: string) =>
      act(botId, async ({ window, lastFrame }) => {
        const image = await window.webContents
          .capturePage()
          .catch(() => lastFrame);
        if (!image || image.isEmpty()) {
          return null;
        }
        // A model pays for an image by its size, and text still reads at this width.
        const { width } = image.getSize();
        return (
          width > SHOT_WIDTH
            ? image.resize({ width: SHOT_WIDTH, quality: "good" })
            : image
        ).toJPEG(70);
      }),

    /** Streams frames for one screen to the computer view (null stops streaming). */
    watch(botId: string | null) {
      const previous = watched;
      watched = botId;
      if (previous && previous !== botId) {
        screens.get(previous)?.window.webContents.setFrameRate(IDLE_FPS);
      }
      if (!botId) {
        return null;
      }
      const screen = open(botId);
      screen.window.webContents.setFrameRate(WATCHED_FPS);
      screen.window.webContents.invalidate();
      return info(screen);
    },

    input(botId: string, input: ScreenInput) {
      const screen = open(botId);
      if (screen.controlledBy !== "user") {
        return;
      }
      const contents = screen.window.webContents;
      switch (input.type) {
        case "mouseDown":
          // Focus follows clicks. Refocusing on every key would drop keystrokes while focus settles.
          contents.focus();
          if (screen.recording) {
            flushTyping(screen);
            // Name what's under the pointer before the click can change the page,
            // but without awaiting: the press must reach the page before its release.
            const step = screen.recording.push("Clicked") - 1;
            const { recording } = screen;
            void contents
              .executeJavaScript(describePointScript(input.x, input.y))
              .then((target: string) => {
                recording[step] =
                  `Clicked ${target || `at (${input.x}, ${input.y})`}`;
              })
              .catch(() => undefined);
          }
          contents.sendInputEvent({
            ...input,
            x: Math.round(input.x),
            y: Math.round(input.y),
          });
          return;
        case "mouseUp":
        case "mouseMove":
          contents.sendInputEvent({
            ...input,
            x: Math.round(input.x),
            y: Math.round(input.y),
          });
          return;
        case "wheel":
          contents.sendInputEvent({
            type: "mouseWheel",
            x: input.x,
            y: input.y,
            deltaX: input.deltaX,
            deltaY: input.deltaY,
          });
          return;
        case "keyDown": {
          const shortcut = input.modifiers.includes("meta")
            ? EDIT_SHORTCUTS[input.keyCode.toLowerCase()]
            : undefined;
          if (shortcut) {
            contents[shortcut]();
            return;
          }
          if (
            screen.recording &&
            (input.keyCode === "Enter" || input.keyCode === "Tab")
          ) {
            flushTyping(screen);
            screen.recording.push(`Pressed ${input.keyCode}`);
          }
          typeKey(screen, {
            type: "keyDown",
            keyCode: input.keyCode,
            modifiers: input.modifiers,
          });
          return;
        }
        case "keyUp":
          typeKey(screen, {
            type: "keyUp",
            keyCode: input.keyCode,
            modifiers: input.modifiers,
          });
          return;
        case "char":
          screen.typed += input.keyCode;
          typeKey(screen, { type: "char", keyCode: input.keyCode });
          return;
      }
    },

    setControl(botId: string, by: "bot" | "user") {
      const screen = open(botId);
      screen.controlledBy = by;
      if (by === "user") {
        screen.window.webContents.focus();
      }
      announce(screen);
    },

    navigateByUser(botId: string, url: string) {
      const screen = open(botId);
      try {
        void screen.window.webContents
          .loadURL(toUrl(url))
          .catch(() => undefined);
      } catch {
        // Not a web address; the screen stays where it is.
      }
    },

    startRecording(botId: string) {
      const screen = open(botId);
      screen.recording = [
        `Started on ${screen.window.webContents.getURL().startsWith("data:") ? "a new tab" : screen.window.webContents.getURL()}`,
      ];
      screen.typed = "";
    },

    stopRecording(botId: string): string[] {
      const screen = open(botId);
      flushTyping(screen);
      const steps = screen.recording ?? [];
      screen.recording = null;
      return steps;
    },

    /** Closes a bot's screen for good (the bot is gone). */
    close(botId: string) {
      if (watched === botId) {
        watched = null;
      }
      screens.get(botId)?.window.destroy();
      screens.delete(botId);
    },

    closeAll() {
      shutDown = true;
      for (const screen of screens.values()) {
        screen.window.destroy();
      }
      screens.clear();
    },

    /** Forgets every login, cookie and cached page on the shared browser. */
    clearBrowsingData: () => computerSession.clearData(),
  };
}

type ScreenModifiers = ("shift" | "control" | "alt" | "meta")[];

const EDIT_SHORTCUTS: Record<
  string,
  "copy" | "paste" | "cut" | "selectAll" | "undo" | "redo"
> = {
  c: "copy",
  v: "paste",
  x: "cut",
  a: "selectAll",
  z: "undo",
};

export type Screens = ReturnType<typeof createScreens>;
