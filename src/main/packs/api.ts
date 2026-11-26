import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { app, dialog, shell } from "electron";
import type { Runner } from "@/agent/runner";
import { addBot } from "@/bots";
import { describeError } from "@/errors";
import { log } from "@/logs";
import { folderError } from "@/mods/definitions";
import type { ModSource } from "@/packs/build";
import { buildPack, mentions, ownWords, packFileName } from "@/packs/build";
import type { Pack, PackBot, PackConnector, PackMod } from "@/packs/format";
import { MAX_MOD_FILE_BYTES, parsePack, serializePack } from "@/packs/format";
import type { ImportPlan } from "@/packs/install";
import { planImport, previewOf, uniqueName } from "@/packs/install";
import { fillPlaceholders, scrubConnector } from "@/packs/secrets";
import { isTaskBot } from "@/projects";
import { studyTrigger } from "@/repo-knowledge";
import type { Services } from "@/services";
import type { ConnectorDraft, Handlers } from "@/shared/api";
import type { ImportChoices, OpenedPack } from "@/shared/packs";
import { MAX_PACK_BYTES, PACK_EXTENSION } from "@/shared/packs";
import type { Bot } from "@/shared/types";
import { directConversationId } from "@/store";

// Bot packs: "Share bot…" saves bots as one .ngbbot file; "Import a bot…" (or
// dropping the file on the window) previews one, then adds its bots to the
// team. A pack is someone else's work, so its mods arrive switched off.

type PackHandlers = Pick<
  Handlers,
  | "planShare"
  | "sharePack"
  | "openPack"
  | "readPack"
  | "importPack"
  | "revealMod"
>;

const TOO_BIG = "This file is too big to be a bot pack.";
const FILTERS = [{ name: "Bot pack", extensions: [PACK_EXTENSION] }];

const isSkipped = (name: string, atRoot: boolean) =>
  name.startsWith(".") ||
  name === "node_modules" ||
  (atRoot && name === "status.json");

/** A mod folder's files, as a pack carries them: no hidden files, packages, symlinks or status.json. */
async function readModFolder(dir: string): Promise<ModSource["files"]> {
  const files: ModSource["files"] = [];
  const walk = async (parts: string[]) => {
    const entries = await readdir(join(dir, ...parts), { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (isSkipped(entry.name, parts.length === 0)) {
        continue;
      }
      const path = [...parts, entry.name];
      // Symlinks could point anywhere on the Mac, so they stay behind.
      if (entry.isDirectory()) {
        // biome-ignore lint/performance/noAwaitInLoops: a folder is read in order.
        await walk(path);
      } else if (entry.isFile()) {
        const full = join(dir, ...path);
        const { size } = await stat(full);
        files.push({
          path: path.join("/"),
          bytes: size > MAX_MOD_FILE_BYTES ? null : await readFile(full),
        });
      }
    }
  };
  await walk([]);
  return files;
}

const bytesOf = (file: PackMod["files"][number]) =>
  "text" in file
    ? Buffer.from(file.text, "utf8")
    : Buffer.from(file.base64, "base64");

/** Whether mods/<folder> holds exactly the pack's files. */
async function sameFiles(dir: string, mod: PackMod) {
  try {
    const installed = await readModFolder(dir);
    return (
      installed.length === mod.files.length &&
      mod.files.every((file) => {
        const match = installed.find(
          (candidate) => candidate.path === file.path
        );
        return match?.bytes
          ? Buffer.from(match.bytes).equals(bytesOf(file))
          : false;
      })
    );
  } catch {
    return false;
  }
}

const fillConnector = (
  source: PackConnector,
  name: string,
  secrets: Record<string, string>
): ConnectorDraft => {
  const fill = (value: string) => fillPlaceholders(value, secrets);
  const fillAll = (record: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(record).map(([key, value]) => [key, fill(value)])
    );
  return source.kind === "http"
    ? {
        name,
        description: source.description,
        kind: "http",
        url: fill(source.url),
        headers: fillAll(source.headers),
      }
    : {
        name,
        description: source.description,
        kind: "stdio",
        command: fill(source.command),
        args: source.args.map(fill),
        env: fillAll(source.env),
      };
};

/** One of a pack's bots as it lands here, and what wakes it to say hello. */
type Placed = { bot: Bot; source: PackBot; trigger?: string };

/** The repo a team pack joins, as Add a project leaves it. */
type Joined = Awaited<ReturnType<Services["projects"]["add"]>>;

export function createPackControls(
  services: Services,
  runner: Runner
): PackHandlers {
  const { store, mods, chat } = services;

  const modFolders = async () =>
    (await readdir(mods.modsDir, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);

  /** The bots being shared, without task bots (they're temporary). */
  const sharedBots = (botIds: string[]) =>
    botIds.flatMap((id) => {
      const bot = store.bots.get(id);
      return bot && !isTaskBot(bot) ? [bot] : [];
    });

  /** Bots led by a repo's chief share as its team: the chief first, then its teammates. */
  const teamOf = (bots: Bot[]) => {
    const [lead] = bots;
    const project = store.projects
      .all()
      .find((candidate) => candidate.chiefBotId === lead?.id);
    return project && lead
      ? { repo: project.name, leadId: lead.id }
      : undefined;
  };

  /** A folder name mods can't load from couldn't be imported either. */
  const shareableMods = () =>
    mods.info().mods.filter((mod) => folderError(mod.folder) === null);

  const routinesOf = (bot: Bot) =>
    store.routines.all().filter((routine) => routine.botId === bot.id);

  /** What the team has that a pack could clash with. */
  async function installed(pack: Pack) {
    const folders = await modFolders();
    const identical = await Promise.all(
      pack.mods.map(async (mod) =>
        folders.includes(mod.folder) &&
        (await sameFiles(join(mods.modsDir, mod.folder), mod))
          ? [mod.folder]
          : []
      )
    );
    return {
      botNames: store.bots.all().map((bot) => bot.name),
      skills: store.skills.all(),
      connectors: store.connectors.all(),
      modFolders: folders,
      identicalMods: identical.flat(),
    };
  }

  async function open(
    text: string,
    fileName: string
  ): Promise<OpenedPack | { error: string }> {
    const parsed = parsePack(text);
    if (!parsed.ok) {
      return { error: parsed.error };
    }
    const plan = planImport(parsed.pack, await installed(parsed.pack));
    return { text, fileName, preview: previewOf(parsed.pack, plan) };
  }

  /** Copies a mod in switched off. It's turned off before its files land, so it never runs unreviewed. */
  async function installMod(folder: string, mod: PackMod) {
    await mods.setEnabled(folder, false);
    // Written in a hidden folder the watcher skips, then moved in whole.
    const staging = join(mods.modsDir, `.import-${randomUUID()}`);
    try {
      for (const file of mod.files) {
        const target = resolve(staging, ...file.path.split("/"));
        if (!target.startsWith(`${staging}${sep}`)) {
          throw new Error(`${file.path} is outside the mod's folder`);
        }
        // biome-ignore lint/performance/noAwaitInLoops: files land one at a time.
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytesOf(file));
      }
      await rename(staging, join(mods.modsDir, folder));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    // Picks it up now (as off) rather than when the watcher gets to it.
    await mods.setEnabled(folder, false);
  }

  async function install(
    plan: ImportPlan,
    choices: ImportChoices,
    joined: Joined | null
  ) {
    const newMods = plan.mods.filter((mod) => !mod.reuse);
    for (const mod of newMods) {
      // biome-ignore lint/performance/noAwaitInLoops: one folder at a time.
      await installMod(mod.folder, mod.source);
    }
    for (const skill of plan.skills.filter((entry) => entry.reuse === null)) {
      store.skills.put({
        id: randomUUID(),
        name: skill.name,
        description: skill.source.description,
        body: skill.source.body,
        createdAt: Date.now(),
      });
    }
    const connectorIds = new Map(
      plan.connectors.map((connector) => {
        if (connector.reuse !== null) {
          return [connector.source.name, connector.reuse];
        }
        const saved = store.connectors.put({
          ...fillConnector(
            connector.source,
            connector.name,
            choices.secrets[connector.source.name] ?? {}
          ),
          id: randomUUID(),
        });
        return [connector.source.name, saved.id];
      })
    );

    // Who each of the pack's bots becomes: a new teammate, or (a team's lead) the repo's new chief.
    const placed = plan.bots.flatMap(({ source, name, lead }): Placed[] => {
      const identity = {
        role: source.role,
        instructions: source.instructions,
        mark: source.mark,
        ...(choices.keepModel && source.model ? { model: source.model } : {}),
      };
      if (lead && joined) {
        // A repo that already has a chief keeps it as it is.
        if (!(joined.isNew && joined.chief)) {
          return [];
        }
        const { chief, project, facts } = joined;
        const others = store.bots
          .all()
          .filter((other) => other.id !== chief.id)
          .map((other) => other.name);
        const bot = store.bots.put({
          ...chief,
          ...identity,
          name: uniqueName(name, others),
        });
        // A new chief studies its repo before it says hello, as one added by hand does.
        return [{ bot, source, trigger: studyTrigger(project.name, facts) }];
      }
      const { bot } = addBot(store, {
        name,
        ...identity,
        ...(joined ? { projectId: joined.project.id } : {}),
        ...(choices.homeFolder && source.workspace === "home" && !joined
          ? { workspace: "home" as const }
          : {}),
      });
      return [{ bot, source }];
    });

    const added = placed.map(({ bot, source, trigger }) => {
      const withConnectors = store.bots.put({
        ...bot,
        connectorIds: source.connectors.flatMap(
          (used) => connectorIds.get(used) ?? []
        ),
      });
      for (const routine of source.routines) {
        store.routines.put({
          id: randomUUID(),
          botId: bot.id,
          name: routine.name,
          instructions: routine.instructions,
          cron: routine.cron,
          enabled: routine.enabled,
          lastRunAt: null,
          createdAt: Date.now(),
          ...(routine.notes ? { state: routine.notes } : {}),
        });
      }
      for (const memory of source.memories ?? []) {
        store.memories.put({
          id: randomUUID(),
          botId: bot.id,
          text: memory,
          createdAt: Date.now(),
        });
      }
      return { bot: withConnectors, trigger };
    });
    services.syncRoutines();

    for (const { bot, trigger } of added) {
      const conversationId = directConversationId(bot.id);
      chat.post({
        kind: "event",
        conversationId,
        botId: null,
        icon: "info",
        text: "Joined from a bot pack",
      });
      for (const mod of newMods) {
        chat.post({
          kind: "event",
          conversationId,
          botId: null,
          icon: "mod",
          text: `Brought the ${mod.source.name} mod, switched off until you review it`,
        });
      }
      runner.introduce(bot, trigger);
    }
    // A team opens on its chief, even one that was already there.
    const opened = joined?.chief ?? added[0]?.bot;
    return {
      conversationId: directConversationId(opened?.id ?? ""),
      mods: newMods.map((mod) => ({
        folder: mod.folder,
        name: mod.source.name,
        description: mod.source.description,
      })),
    };
  }

  return {
    planShare: (botIds) => {
      const bots = sharedBots(botIds);
      const words = bots.flatMap((bot) => ownWords(bot, routinesOf(bot)));
      const connectors = store.connectors.all();
      const team = teamOf(bots);
      return {
        team: team ? { repo: team.repo } : null,
        bots: bots.map((bot) => ({
          id: bot.id,
          name: bot.name,
          role: bot.role,
          mark: bot.mark,
          routines: routinesOf(bot).map(({ name, cron }) => ({ name, cron })),
          memories: store.memories
            .all()
            .filter((memory) => memory.botId === bot.id).length,
          connectors: connectors
            .filter((connector) => bot.connectorIds.includes(connector.id))
            .map((connector) => ({
              name: connector.name,
              secrets: scrubConnector(connector).secrets.length,
            })),
        })),
        skills: store.skills.all().map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.description,
          used: mentions(words, skill.name),
        })),
        mods: shareableMods().map((mod) => ({
          folder: mod.folder,
          name: mod.name,
          description: mod.description,
          used:
            mentions(words, mod.name) ||
            mentions(words, mod.folder) ||
            words.some((text) => text.includes(`mod_${mod.folder}__`)),
        })),
      };
    },

    sharePack: async (request) => {
      const bots = sharedBots(request.botIds);
      const [first] = bots;
      if (!first) {
        return { error: "That bot is gone." };
      }
      const modSources = await Promise.all(
        shareableMods()
          .filter((mod) => request.modFolders.includes(mod.folder))
          .map(async (mod) => ({
            folder: mod.folder,
            name: mod.name,
            description: mod.description,
            files: await readModFolder(join(mods.modsDir, mod.folder)),
          }))
      );
      const team = teamOf(bots);
      const { pack, leftOut } = buildPack({
        bots: bots.map((bot) => ({
          bot,
          routines: routinesOf(bot),
          memories: store.memories
            .all()
            .filter((memory) => memory.botId === bot.id),
        })),
        skills: store.skills
          .all()
          .filter((skill) => request.skillIds.includes(skill.id)),
        connectors: store.connectors.all(),
        mods: modSources,
        includeMemories: request.includeMemories,
        ...(team ? { team } : {}),
        app: app.getVersion(),
        now: new Date(),
      });
      // Never write a pack the app couldn't read back.
      const file = serializePack(pack);
      const check = parsePack(file);
      if (!check.ok) {
        log.error(
          "packs",
          `Made a pack that doesn't read back: ${check.error}`
        );
        return {
          error: check.error.replace(
            "This pack is damaged",
            "This bot can't be shared yet"
          ),
        };
      }
      const picked = await dialog.showSaveDialog({
        title: team ? `Share the ${team.repo} team` : `Share ${first.name}`,
        defaultPath: packFileName(team ? `${team.repo} team` : first.name),
        filters: FILTERS,
      });
      if (picked.canceled || !picked.filePath) {
        return null;
      }
      try {
        await writeFile(picked.filePath, file);
        log.info(
          "packs",
          `Shared ${bots.length} bot(s), ${pack.mods.length} mod(s); left out ${leftOut.length} item(s)`
        );
        return { path: picked.filePath, leftOut };
      } catch (error) {
        log.error("packs", "Couldn't save a bot pack", error);
        return { error: describeError(error) };
      }
    },

    openPack: async () => {
      const picked = await dialog.showOpenDialog({
        title: "Import a bot",
        properties: ["openFile"],
        filters: FILTERS,
      });
      const [path] = picked.filePaths;
      if (picked.canceled || !path) {
        return null;
      }
      try {
        if ((await stat(path)).size > MAX_PACK_BYTES) {
          return { error: TOO_BIG };
        }
        return await open(await readFile(path, "utf8"), basename(path));
      } catch (error) {
        return { error: describeError(error) };
      }
    },

    readPack: (text, fileName) =>
      Buffer.byteLength(text) > MAX_PACK_BYTES
        ? { error: TOO_BIG }
        : open(text, fileName),

    importPack: async (text, choices) => {
      const parsed = parsePack(text);
      if (!parsed.ok) {
        return { error: parsed.error };
      }
      const { team } = parsed.pack;
      try {
        let joined: Joined | null = null;
        if (team) {
          const picked = await dialog.showOpenDialog({
            title: "Pick the repo for this team",
            message: `Pick the git repository the ${team.repo} team joins.`,
            properties: ["openDirectory"],
          });
          const [folder] = picked.filePaths;
          if (picked.canceled || !folder) {
            return null;
          }
          joined = await services.projects.add(folder);
        }
        // Planned again: the team may have changed since the preview, and a team's repo is known now.
        const plan = planImport(
          parsed.pack,
          await installed(parsed.pack),
          joined?.project.name
        );
        const imported = await install(plan, choices, joined);
        log.info(
          "packs",
          `Imported ${plan.bots.length} bot(s) and ${imported.mods.length} mod(s), switched off`
        );
        return imported;
      } catch (error) {
        log.error("packs", "Couldn't import a bot pack", error);
        return { error: describeError(error) };
      }
    },

    revealMod: async (folder) => {
      if (folderError(folder) === null) {
        await shell.openPath(join(mods.modsDir, folder));
      }
    },
  };
}
