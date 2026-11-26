import { rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, dialog, session, shell } from "electron";
import type { Runner } from "@/agent/runner";
import { describeError } from "@/errors";
import { chatMarkdown, chatTitle, exportFileName } from "@/export";
import { closeLog, log, logFile } from "@/logs";
import type { Services } from "@/services";
import type { Handlers } from "@/shared/api";

// Settings → Data and "Export chat…": where the app keeps things, and how to
// take a chat out or wipe everything.

/** What "Delete all data" removes from the data folder, apart from the Computer folder. */
const APP_DATA = [
  // The store (see index.ts) with SQLite's side files.
  "not-grok-bot.db",
  "not-grok-bot.db-wal",
  "not-grok-bot.db-shm",
  // Codex's home, which holds the ChatGPT sign-in.
  "Codex",
  // Copilot's home, which holds a sign-in made with `copilot login`.
  "Copilot",
  "Worktrees",
  // What the Modder drafted for mods and theme.css, waiting for an OK.
  "Mod drafts",
  "logs",
  // The bots' browser profile: whatever clearing it left behind, like visited sites' state.
  "Partitions",
];

type DataHandlers = Pick<
  Handlers,
  "exportChat" | "dataInfo" | "openDataFolder" | "revealLogs" | "deleteAllData"
>;

export function createDataControls(
  services: Services,
  runner: Runner
): DataHandlers {
  const { store } = services;
  const dataDir = app.getPath("userData");
  const logPath = () => logFile() ?? join(dataDir, "logs", "main.log");

  return {
    exportChat: async (conversationId) => {
      const conversation = store.conversations.get(conversationId);
      if (!conversation) {
        return { error: "That chat is gone." };
      }
      const authors = [...store.formerBots.all(), ...store.bots.all()];
      const chat = {
        conversation,
        items: store.items.list(conversationId),
        names: new Map(authors.map((bot) => [bot.id, bot.name])),
        userName: store.settings().userName,
      };
      const picked = await dialog.showSaveDialog({
        title: "Export chat",
        defaultPath: exportFileName(chatTitle(chat)),
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (picked.canceled || !picked.filePath) {
        return null;
      }
      try {
        await writeFile(picked.filePath, chatMarkdown(chat));
        return { path: picked.filePath };
      } catch (error) {
        log.error("data", "Couldn't save an exported chat", error);
        return { error: describeError(error) };
      }
    },

    dataInfo: () => ({
      dataDir,
      logFile: logPath(),
      version: app.getVersion(),
    }),

    openDataFolder: async () => {
      await shell.openPath(dataDir);
    },

    revealLogs: () => shell.showItemInFolder(logPath()),

    /**
     * Stops every bot, deletes what the app keeps, and relaunches it fresh on
     * onboarding. Starting a new process is what guarantees nothing from before
     * lingers in memory (queued turns, waiters, timers, live connections).
     */
    deleteAllData: async ({ computerFiles }) => {
      log.info(
        "data",
        `Deleting all data${computerFiles ? ", Computer folder included" : ""}`
      );
      runner.stopAll();
      // Removing projects takes their task bots' worktrees and branches out of
      // the repos properly, instead of leaving git pointing at deleted folders.
      await Promise.all(
        store.projects
          .all()
          .map((project) =>
            services.projects
              .remove(project)
              .catch((error) =>
                log.error("data", `Couldn't remove ${project.name}`, error)
              )
          )
      );
      services.screens.closeAll();
      services.terminal.killAll();
      services.engines.codex.close();
      services.engines.copilot.close();
      await services.connectors.closeAll();
      await Promise.allSettled([
        services.screens.clearBrowsingData(),
        session.defaultSession.clearData(),
      ]);
      // From here to exit nothing awaits, so no other work can reach the closed store.
      store.close();
      closeLog();
      const doomed = computerFiles ? [...APP_DATA, "Computer"] : APP_DATA;
      try {
        for (const name of doomed) {
          rmSync(join(dataDir, name), { recursive: true, force: true });
        }
      } finally {
        // Even after a partial wipe, a fresh start beats an app whose store is closed.
        // Under `bun run dev` the dev server stops with this process, so a
        // relaunch would only open a blank window.
        if (!process.env.ELECTRON_RENDERER_URL) {
          app.relaunch();
        }
        app.exit(0);
      }
    },
  };
}
