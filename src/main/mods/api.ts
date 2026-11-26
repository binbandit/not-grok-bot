import { shell } from "electron";
import type { Mods } from "@/mods/runtime";
import type { Handlers } from "@/shared/api";

// Settings → Mods, the Mods tab of a bot's computer, and theme.css.

type ModHandlers = Pick<
  Handlers,
  | "modsInfo"
  | "setModEnabled"
  | "reloadMods"
  | "openModsFolder"
  | "themeCss"
  | "renderModPanel"
  | "runModCommand"
>;

export const createModControls = (mods: Mods): ModHandlers => ({
  modsInfo: () => mods.info(),
  setModEnabled: (folder, enabled) => mods.setEnabled(folder, enabled),
  reloadMods: () => mods.reload(),
  openModsFolder: async () => {
    await shell.openPath(mods.modsDir);
  },
  themeCss: () => mods.themeCss(),
  renderModPanel: (mod, id, botId) => mods.renderPanel(mod, id, botId),
  runModCommand: (mod, id, botId) => mods.runCommand(mod, id, botId),
});
