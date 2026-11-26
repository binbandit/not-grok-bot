import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { log } from "@/logs";

// theme.css: the person's own CSS over the app's, sent to the window as saved.

/** Editors save in a burst (a temporary file, then a rename); read once it settles. */
const SETTLE_MS = 50;

export const readTheme = (home: string) =>
  readFile(join(home, "theme.css"), "utf8").catch(() => "");

/** Calls `saved` with theme.css's text after each save. */
export function watchTheme(home: string, saved: (css: string) => void) {
  let timer: NodeJS.Timeout | undefined;
  try {
    // The folder, not the file: editors often save by replacing the file.
    const watcher = watch(home, (_event, name) => {
      if (name !== "theme.css") {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(async () => saved(await readTheme(home)), SETTLE_MS);
    });
    watcher.on("error", (error) =>
      log.error("mods", "Stopped watching theme.css", error)
    );
  } catch (error) {
    log.error("mods", "Couldn't watch theme.css", error);
  }
}
