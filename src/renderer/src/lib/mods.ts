import { create } from "zustand";
import { api, on } from "@/lib/bridge";
import type { ModsInfo } from "@/shared/api";

// Mods and theme.css live in the home folder and change while the app runs;
// main sends both whenever they do.

export const useMods = create<ModsInfo>()(() => ({
  home: "",
  safeMode: false,
  mods: [],
  panels: [],
}));

const THEME_STYLE_ID = "ngb-theme";

/** theme.css is a <style> kept last in <head>, so it wins over the app's own styles. */
function applyTheme(css: string) {
  const style =
    document.querySelector(`#${THEME_STYLE_ID}`) ??
    document.createElement("style");
  style.id = THEME_STYLE_ID;
  style.textContent = css;
  document.head.append(style);
}

/** Call once, before the app renders, so a theme is in place for the first paint. */
export function initMods() {
  // A save that arrives first is newer than the startup read.
  let saved = false;
  void api.themeCss().then((css) => saved || applyTheme(css));
  on("themeCss", ({ css }) => {
    saved = true;
    applyTheme(css);
  });
  void api.modsInfo().then((info) => useMods.setState(info));
  on("mods", (info) => useMods.setState(info));
}
