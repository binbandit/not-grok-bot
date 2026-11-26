import type { MenuItemConstructorOptions } from "electron";
import { shell } from "electron";
import type { Mods } from "@/mods/runtime";

/** The native Mods menu: every running mod's commands, then the ways to manage mods. */
export function modsMenu(
  mods: Mods,
  hooks: {
    safeMode: boolean;
    openSettings: () => void;
    /** A command failed; nothing on screen would say so otherwise. */
    failed: (error: string) => void;
  }
): MenuItemConstructorOptions[] {
  const commands = mods
    .menu()
    .flatMap(({ folder, commands: entries }, index) => [
      ...(index > 0 ? [{ type: "separator" as const }] : []),
      ...entries.map(({ id, title }) => ({
        label: title,
        click: () =>
          void mods.runCommand(folder, id, null).then((result) => {
            if ("error" in result) {
              hooks.failed(result.error);
            }
          }),
      })),
    ]);
  const placeholder = hooks.safeMode
    ? "Safe Mode: Mods Are Off"
    : "No Mod Commands";
  return [
    ...(commands.length > 0
      ? commands
      : [{ label: placeholder, enabled: false }]),
    { type: "separator" },
    {
      label: "Open Mods Folder",
      click: () => void shell.openPath(mods.modsDir),
    },
    { label: "Reload Mods", click: () => void mods.reload() },
    { label: "Mods Settings…", click: hooks.openSettings },
  ];
}
