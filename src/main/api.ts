import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { dialog, shell } from "electron";
import type { Runner } from "@/agent/runner";
import { draftSkill } from "@/agent/teach";
import { settleWaiter } from "@/agent/waiters";
import { addBot, freshMark, removeBot } from "@/bots";
import {
  configuredModel,
  listModels,
  saveApiKey,
  testGateway,
} from "@/gateway";
import { changesSince } from "@/git";
import { isTaskBot } from "@/projects";
import { nextRun } from "@/scheduler";
import type { Services } from "@/services";
import type { Handlers } from "@/shared/api";
import type { Item, SearchResult } from "@/shared/types";
import { directConversationId } from "@/store";

const LETTERS = "ABCDEFGHIJ";
const PREVIEW_CHARS = 64;

/** "…you've got no research flag, @Design t…" around the first match. */
function snippet(text: string, query: string) {
  const flat = text.replace(/\s+/gu, " ");
  const at = flat.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, at - 24);
  const piece = flat.slice(start, start + PREVIEW_CHARS);
  return `${start > 0 ? "…" : ""}${piece}${start + PREVIEW_CHARS < flat.length ? "…" : ""}`;
}

export function createApi(
  services: Services,
  runner: Runner,
  hooks: {
    setViewing: (conversationId: string | null) => void;
    applyTheme: () => void;
  }
): Handlers {
  const { store, chat, screens, workspace } = services;

  const conversationTitle = (conversationId: string) => {
    const conversation = store.conversations.get(conversationId);
    if (!conversation) {
      return "";
    }
    const names = conversation.botIds.map(
      (id) => store.bots.get(id)?.name ?? "Bot"
    );
    return conversation.name ?? names.join(", ");
  };

  /** The bot folder a path belongs to; the renderer may only touch files inside one. */
  const knownFolder = (path: string) => {
    const absolute = resolve(path);
    const folders = [workspace, ...store.bots.all().map(services.workspaceFor)];
    const folder = folders.find((candidate) => candidate.contains(absolute));
    if (!folder) {
      throw new Error("That file is outside the bots' folders.");
    }
    return folder;
  };

  const findItem = <K extends Item["kind"]>(id: string, kind: K) => {
    const item = store.items.get(id);
    return item?.kind === kind
      ? (item as Extract<Item, { kind: K }>)
      : undefined;
  };

  return {
    bootstrap: () => ({
      settings: store.settings(),
      bots: store.bots.all(),
      conversations: store.conversations.all(),
      routines: store.routines.all(),
      memories: store.memories.all(),
      skills: store.skills.all(),
      connectors: store.connectors.all(),
      approvalRules: store.approvalRules.all(),
      projects: store.projects.all(),
      working: runner.working(),
      workspaceDir: workspace.root,
    }),

    listItems: (conversationId) => store.items.recent(conversationId, 600),

    search: (query) => {
      const needle = query.trim().toLowerCase();
      if (!needle) {
        return [];
      }
      const results: SearchResult[] = [];
      for (const conversation of store.conversations.all()) {
        const title = conversationTitle(conversation.id);
        if (
          conversation.kind === "group" &&
          title.toLowerCase().includes(needle)
        ) {
          results.push({
            kind: "group",
            conversationId: conversation.id,
            title,
            subtitle: "Group chat",
          });
        }
      }
      for (const bot of store.bots.all()) {
        if (`${bot.name} ${bot.role}`.toLowerCase().includes(needle)) {
          results.push({
            kind: "agent",
            conversationId: directConversationId(bot.id),
            botId: bot.id,
            title: bot.name,
            subtitle: bot.role,
          });
        }
      }
      for (const item of store.items.search(needle)) {
        if (
          (item.kind === "user" || item.kind === "bot") &&
          store.conversations.get(item.conversationId)
        ) {
          const title = conversationTitle(item.conversationId);
          const group =
            store.conversations.get(item.conversationId)?.kind === "group";
          results.push({
            kind: "message",
            conversationId: item.conversationId,
            itemId: item.id,
            title: group
              ? `In ${title}`
              : item.kind === "user"
                ? `You to ${title}`
                : `${title} to you`,
            subtitle: snippet(item.text, needle),
          });
        }
      }
      return results;
    },

    saveSettings: (patch) => {
      store.saveSettings({ ...store.settings(), ...patch });
      hooks.applyTheme();
    },

    saveGateway: (draft) => {
      const settings = store.settings();
      if (draft.apiKey !== undefined) {
        saveApiKey(store, draft.apiKey.trim());
      }
      store.saveSettings({
        ...settings,
        gateway: {
          preset: draft.preset,
          baseURL: draft.baseURL.trim(),
          model: draft.model.trim(),
          vision: draft.vision,
          hasApiKey:
            draft.apiKey === undefined
              ? settings.gateway.hasApiKey
              : draft.apiKey.trim() !== "",
        },
      });
    },

    testGateway: (draft) => testGateway(store, draft),
    listModels: (draft) => listModels(store, draft).catch(() => []),

    createBot: (draft) => {
      const created = addBot(store, draft);
      runner.introduce(created.bot);
      return created;
    },

    updateBot: (id, patch) => {
      const bot = store.bots.get(id);
      if (bot) {
        store.bots.put({ ...bot, ...patch });
      }
    },

    deleteBot: async (id) => {
      const bot = store.bots.get(id);
      if (!bot) {
        return;
      }
      const project = store.projects
        .all()
        .find((candidate) => candidate.chiefBotId === id);
      if (project) {
        await services.projects.remove(project);
      } else if (isTaskBot(bot)) {
        await services.projects.retire(bot, "discarded");
      } else {
        runner.stop(directConversationId(id));
        removeBot(store, id);
        services.syncRoutines();
      }
    },

    suggestMark: () => freshMark(store),

    addProject: async () => {
      const picked = await dialog.showOpenDialog({
        title: "Add a project",
        message: "Pick a git repository for a chief to lead.",
        properties: ["openDirectory"],
      });
      const [folder] = picked.filePaths;
      if (picked.canceled || !folder) {
        return null;
      }
      try {
        const { chief, isNew } = await services.projects.add(folder);
        if (!chief) {
          return { error: "This project's chief is missing." };
        }
        if (isNew) {
          runner.introduce(chief);
        }
        return { conversationId: directConversationId(chief.id) };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    removeProject: async (id) => {
      const project = store.projects.get(id);
      if (project) {
        await services.projects.remove(project);
      }
    },

    updateProject: (id, patch) => {
      const project = store.projects.get(id);
      if (project) {
        store.projects.put({ ...project, ...patch });
      }
    },

    retireTask: async (botId, outcome) => {
      const bot = store.bots.get(botId);
      if (bot && isTaskBot(bot)) {
        await services.projects.retire(bot, outcome);
      }
    },

    checkMerges: () => services.projects.checkMerges(),

    changes: (botId) => {
      const bot = store.bots.get(botId);
      if (!bot?.projectId) {
        return null;
      }
      const folder = services.workspaceFor(bot).root;
      return changesSince(folder, bot.task?.startCommit ?? "HEAD");
    },

    createGroup: (botIds, name) =>
      store.conversations.put({
        id: `group:${randomUUID()}`,
        kind: "group",
        name: name?.trim() || null,
        botIds,
        pinned: false,
        unread: false,
        preview: "Group chat",
        updatedAt: Date.now(),
      }),

    updateConversation: (id, patch) => {
      const conversation = store.conversations.get(id);
      if (conversation) {
        store.conversations.put({ ...conversation, ...patch });
      }
    },

    deleteConversation: (id) => {
      runner.stop(id);
      store.items.deleteConversation(id);
      const conversation = store.conversations.get(id);
      if (conversation?.kind === "group") {
        store.conversations.delete(id);
      } else if (conversation) {
        // A bot's own chat can be cleared, but the bot keeps its home in the list.
        store.conversations.put({
          ...conversation,
          preview: "",
          unread: false,
        });
      }
    },

    setViewing: (conversationId) => {
      hooks.setViewing(conversationId);
      const conversation = conversationId
        ? store.conversations.get(conversationId)
        : undefined;
      if (conversation?.unread) {
        store.conversations.put({ ...conversation, unread: false });
      }
    },

    send: (conversationId, message) => {
      chat.post({
        kind: "user",
        conversationId,
        text: message.text,
        attachments: message.attachments,
        replyTo: message.replyTo,
      });
      runner.onUserMessage(conversationId, message.text);
    },

    stop: (conversationId) => runner.stop(conversationId),

    answerChoice: (itemId, option) => {
      const item = findItem(itemId, "choice");
      const answer = item?.options[option];
      if (!item || answer === undefined || item.answer !== null) {
        return;
      }
      chat.update({ ...item, answer: option });
      const text = `${LETTERS[option]}: ${answer}`;
      chat.post({
        kind: "user",
        conversationId: item.conversationId,
        text,
        attachments: [],
      });
      runner.onUserMessage(item.conversationId, text);
    },

    resolveApproval: (itemId, decision) => {
      const item = findItem(itemId, "approval");
      if (item?.status === "pending" && !settleWaiter(itemId, decision)) {
        // Nobody is waiting any more (the app restarted or the run stopped).
        chat.update({ ...item, status: "expired" });
      }
    },

    resolveTakeover: (itemId) => {
      const item = findItem(itemId, "takeover");
      if (!item) {
        return;
      }
      screens.setControl(item.botId, "bot");
      if (item.status === "pending" && !settleWaiter(itemId, true)) {
        chat.update({ ...item, status: "expired" });
      }
    },

    react: (itemId, emoji) => {
      const item = store.items.get(itemId);
      if (item) {
        const { reaction: _previous, ...rest } = item;
        store.items.put(emoji ? { ...rest, reaction: emoji } : (rest as Item));
      }
    },

    pickAttachments: async () => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile", "multiSelections"],
      });
      return result.canceled
        ? []
        : Promise.all(
            result.filePaths.map((path) => workspace.importFile(path))
          );
    },

    saveRoutine: (id, draft) => {
      nextRun(draft.cron);
      const existing = id ? store.routines.get(id) : undefined;
      const routine = store.routines.put({
        id: existing?.id ?? randomUUID(),
        botId: draft.botId,
        name: draft.name,
        instructions: draft.instructions,
        cron: draft.cron,
        enabled: draft.enabled ?? existing?.enabled ?? true,
        lastRunAt: existing?.lastRunAt ?? null,
        createdAt: existing?.createdAt ?? Date.now(),
      });
      services.syncRoutines();
      return routine;
    },

    deleteRoutine: (id) => {
      store.routines.delete(id);
      services.syncRoutines();
    },

    runRoutine: (id) => {
      const routine = store.routines.get(id);
      if (routine) {
        runner.runRoutine(routine);
      }
    },

    describeCron: (cron) => {
      try {
        const next = nextRun(cron);
        return next
          ? { ok: true, next }
          : { ok: false, error: "This schedule never runs." };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    deleteMemory: (id) => store.memories.delete(id),

    saveSkill: (id, draft) => {
      const existing = id ? store.skills.get(id) : undefined;
      return store.skills.put({
        ...draft,
        id: existing?.id ?? randomUUID(),
        createdAt: existing?.createdAt ?? Date.now(),
      });
    },

    deleteSkill: (id) => store.skills.delete(id),

    saveConnector: async (id, draft) => {
      const connector = store.connectors.put({
        ...draft,
        id: id ?? randomUUID(),
      });
      await services.connectors.forget(connector.id);
      return connector;
    },

    deleteConnector: async (id) => {
      store.connectors.delete(id);
      await services.connectors.forget(id);
      for (const bot of store.bots
        .all()
        .filter((candidate) => candidate.connectorIds.includes(id))) {
        store.bots.put({
          ...bot,
          connectorIds: bot.connectorIds.filter(
            (connectorId) => connectorId !== id
          ),
        });
      }
    },

    testConnector: async (draft) => {
      try {
        return { ok: true, tools: await services.connectors.test(draft) };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    deleteApprovalRule: (id) => store.approvalRules.delete(id),

    watchScreen: (botId) => screens.watch(botId),
    screenInput: (botId, input) => screens.input(botId, input),
    setScreenControl: (botId, by) => screens.setControl(botId, by),
    navigateScreen: (botId, url) => screens.navigateByUser(botId, url),

    startTeaching: (botId) => {
      screens.setControl(botId, "user");
      screens.startRecording(botId);
    },

    finishTeaching: async (botId, goal) => {
      const steps = screens.stopRecording(botId);
      screens.setControl(botId, "bot");
      if (steps.length <= 1) {
        return {
          error:
            "Nothing was recorded. Do the task on the screen while recording.",
        };
      }
      const configured = configuredModel(store);
      if ("error" in configured) {
        return configured;
      }
      const draft = await draftSkill(configured.model, goal, steps);
      if ("error" in draft) {
        return draft;
      }
      return store.skills.put({
        ...draft,
        id: randomUUID(),
        createdAt: Date.now(),
      });
    },

    cancelTeaching: (botId) => {
      screens.stopRecording(botId);
      screens.setControl(botId, "bot");
    },

    terminalLog: () => services.terminal.log(),
    listFiles: async (botId, dir) => {
      const bot = botId ? store.bots.get(botId) : undefined;
      const folder = bot ? services.workspaceFor(bot) : workspace;
      const current = dir ? folder.resolvePath(dir) : folder.root;
      return {
        root: folder.root,
        dir: current,
        entries: await folder.list(current),
      };
    },

    readFile: async (path) => {
      const file = await knownFolder(path).read(path);
      if (file.kind === "image") {
        return {
          kind: "image",
          dataUrl: `data:${file.mediaType};base64,${file.bytes.toString("base64")}`,
        };
      }
      return file.kind === "text"
        ? { kind: "text", text: file.text.slice(0, 400_000) }
        : file;
    },

    revealInFinder: (path) =>
      shell.showItemInFolder(knownFolder(path).resolvePath(path)),
  };
}
