import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { app, dialog, shell } from "electron";

/**
 * Runs without taking over the Mac, for tests: no Dock icon or menu bar, a
 * window nobody sees, and no notifications. The open chat counts as seen, as
 * if someone were looking at it.
 */
export const background = process.env.NGB_BACKGROUND === "1";

/**
 * In the background the window is shown, so Chromium keeps drawing it for the
 * tests (and their screenshots), but it's see-through from its first frame,
 * with no shadow. Showing it inactive alone would still put it in front of
 * every other app's windows.
 */
export const windowOptions: BrowserWindowConstructorOptions = background
  ? { opacity: 0, hasShadow: false }
  : {};

/** Brings a window forward, or in the background shows it out of sight, letting clicks through to what's under it. */
export function reveal(window: BrowserWindow) {
  if (background) {
    window.setIgnoreMouseEvents(true);
    window.showInactive();
    return;
  }
  window.show();
  window.focus();
}

/**
 * In the background nothing is handed to another app either: Finder, the
 * browser, Terminal (a sign-in script) and the file dialogs would each come to
 * the front, and a login item would outlast the run. Specs that need one
 * replace it on the module, as they always have.
 */
export function stayInBackground() {
  if (!background) {
    return;
  }
  shell.openPath = () => Promise.resolve("");
  shell.openExternal = () => Promise.resolve();
  shell.showItemInFolder = () => undefined;
  dialog.showOpenDialog = () =>
    Promise.resolve({ canceled: true, filePaths: [] });
  dialog.showSaveDialog = () =>
    Promise.resolve({ canceled: true, filePath: "" });
  app.setLoginItemSettings = () => undefined;
  if (process.platform === "darwin") {
    // Before launching finishes, so the Dock icon never shows at all.
    app.once("will-finish-launching", () =>
      app.setActivationPolicy("accessory")
    );
  }
}
