import { join } from "node:path";
import type { MenuItemConstructorOptions } from "electron";
import { Menu, nativeImage, Tray } from "electron";
import type {
  TeamState,
  TrayAction,
  TrayGlyph,
  TrayItem,
} from "@/always-on/tray-menu";
import {
  teamSummary,
  trayGlyph,
  trayMenu,
  trayTitle,
} from "@/always-on/tray-menu";

// The menu bar item: the team's mark (see resources/tray), how many chats need
// the human beside it, and a menu to open the app, those chats, pause or quit.

const GLYPHS = join(import.meta.dirname, "../../resources/tray");

/** Template images, so macOS tints them for a light or dark menu bar. Loading by path picks up the @2x file. */
function glyph(name: TrayGlyph) {
  const image = nativeImage.createFromPath(join(GLYPHS, `${name}.png`));
  image.setTemplateImage(true);
  return image;
}

function menuItem(
  item: TrayItem,
  act: (action: TrayAction) => void
): MenuItemConstructorOptions {
  switch (item.type) {
    case "separator":
      return { type: "separator" };
    case "status":
      return { label: item.label, enabled: false };
    case "header":
      return { type: "header", label: item.label };
    case "action":
      return {
        label: item.label,
        sublabel: item.sublabel,
        click: () => act(item.action),
      };
  }
}

export function createTray(act: (action: TrayAction) => void) {
  const tray = new Tray(glyph("idle"));
  let shown: TrayGlyph = "idle";
  /** What's drawn now, so a change elsewhere in the app doesn't rebuild the menu for nothing. */
  let drawn = "";
  return {
    render(state: TeamState) {
      const key = JSON.stringify(state);
      if (key === drawn) {
        return;
      }
      drawn = key;
      const next = trayGlyph(state);
      if (next !== shown) {
        tray.setImage(glyph(next));
        shown = next;
      }
      tray.setTitle(trayTitle(state), { fontType: "monospacedDigit" });
      tray.setToolTip(`Not Grok Bot: ${teamSummary(state)}`);
      tray.setContextMenu(
        Menu.buildFromTemplate(
          trayMenu(state).map((item) => menuItem(item, act))
        )
      );
    },
    destroy: () => tray.destroy(),
  };
}
