import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { app, dialog, shell } from "electron";

import { backgroundHold } from "@/agent/background-work";
import { builtinSkills } from "@/agent/builtin-skills";
import { createProviderChecks } from "@/agent/engines/checks";
import { createPlans } from "@/agent/engines/plans";
import { hostSkills } from "@/agent/host-skills";
import type { Runner } from "@/agent/runner";
import { draftSkill } from "@/agent/teach";
import { settleWaiter } from "@/agent/waiters";
import { background } from "@/background";
import { addBot, freshMark, removeBot } from "@/bots";
import { createDataControls } from "@/data";
import { isInstalled } from "@/env";
import { listModels, saveGateway, testGateway } from "@/gateway";
import { changesSince } from "@/git";
import { createDeveloperControls } from "@/local-api/developer";
import { createModControls } from "@/mods/api";
import { createPackControls } from "@/packs/api";
import { isTaskBot } from "@/projects";
import { studyTrigger } from "@/repo-knowledge";
import { watchCommands, watchProblem } from "@/routine-watch";
import { nextRun } from "@/scheduler";
import { search } from "@/search";
import type { Services } from "@/services";
import type { Handlers } from "@/shared/api";
import { modelFor } from "@/shared/models";
import { addUsage, NO_USAGE } from "@/shared/plans";
import { firstEmoji } from "@/shared/reactions";
import type { Item, Snapshot } from "@/shared/types";
import { directConversationId } from "@/store";
import { hireTeammate } from "@/teammates";

const LETTERS = "ABCDEFGHIJ";

export function createApi(
  services: Services,
  runner: Runner,
  hooks: {
    setViewing: (conversationId: string | null) => void;
    applyTheme: () => void;
    /** The chats that wait on the human (see always-on). */
    waiting: () => Snapshot["waiting"];
    alwaysOn: Pick<
      Handlers,
      "setPaused" | "loginItem" | "setOpenAtLogin" | "openLoginItemsSettings"
    >;
  }
): Handlers {
  const { store, chat, screens, workspace } = services;
  /** Watch commands run in the bot's folder, so that's where they must only look. */
  const watchProblemFor = (botId: string, commands: string[]) => {
    const bot = store.bots.get(botId);
    return watchProblem(
      commands,
      (bot ? services.workspaceFor(bot) : workspace).root
    );
  };
  const plans = createPlans(store);
  const checks = createProviderChecks(services.engines, plans);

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
    bootstrap: async () => ({
      settings: store.settings(),
      bots: store.bots.all(),
      conversations: store.conversations.all(),
      routines: store.routines.all(),
      memories: store.memories.all(),
      skills: store.skills.all(),
      builtinSkills: builtinSkills(isInstalled),
      connectors: store.connectors.all(),
      approvalRules: store.approvalRules.all(),
      projects: store.projects.all(),
      formerBots: store.formerBots.all(),
      working: runner.working(),
      paused: runner.paused(),
      waiting: hooks.waiting(),
      workspaceDir: workspace.root,
      photo: await services.profile.photo(),
    }),

    listItems: (conversationId) => store.items.recent(conversationId, 600),

    search: (query) => search(store, query),

    saveSettings: (patch) => {
      store.saveSettings({ ...store.settings(), ...patch });
      hooks.applyTheme();
    },

    saveGateway: (draft) => saveGateway(store, draft),

    testGateway: (draft) => testGateway(store, draft),
    providerStatus: (provider) => checks.status(provider),
    detectProviders: () => checks.detect(),
    plans: () => plans.info(),
    botUsage: (botId) => {
      const now = new Date();
      const work = plans.work(now);
      const bot = store.bots.get(botId);
      return {
        today: plans
          .info(now)
          .usage.filter((entry) => entry.botId === botId)
          .reduce(addUsage, NO_USAGE),
        backgroundTurns: work.background[botId] ?? 0,
        routines: Object.fromEntries(
          store.routines
            .all()
            .flatMap(({ id, botId: owner }) =>
              owner === botId && work.routines[id]
                ? [[id, work.routines[id]]]
                : []
            )
        ),
        hold: bot
          ? backgroundHold({ plans, settings: store.settings() }, bot, now)
          : null,
      };
    },
    signInCodex: () => services.engines.codex.signIn(),
    signOutCodex: () => services.engines.codex.signOut(),
    signInClaude: () => services.engines.claude.signIn(),
    signInCopilot: () => services.engines.copilot.signIn(),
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
        runner.stopBot(id);
        screens.close(id);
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
        const added = await services.projects.add(folder);
        const { chief } = added;
        if (!chief) {
          return { error: "This project's chief is missing." };
        }
        if (added.isNew) {
          // A new chief studies its repo before it says hello.
          runner.introduce(
            chief,
            studyTrigger(added.project.name, added.facts)
          );
        }
        return { conversationId: directConversationId(chief.id) };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    hireTeammate: async (projectId, templateId) => {
      const hired = await hireTeammate(store, projectId, templateId);
      if ("error" in hired) {
        return hired;
      }
      if (hired.isNew) {
        services.syncRoutines();
        runner.introduce(hired.bot);
      }
      return { conversationId: directConversationId(hired.bot.id) };
    },

    removeProject: async (id) => {
      const project = store.projects.get(id);
      if (project) {
        await services.projects.remove(project);
      }
    },

    updateProject: async (id, patch) => {
      if (services.projects.patchProject(id, () => patch)) {
        await services.projects.policyChanged(id);
      }
    },

    retireTask: async (botId, outcome) => {
      const bot = store.bots.get(botId);
      if (bot && isTaskBot(bot)) {
        await services.projects.retire(bot, outcome);
      }
    },

    checkMerges: () => services.projects.checkMerges(),

    mergeTask: (botId) => {
      const bot = store.bots.get(botId);
      return bot && isTaskBot(bot)
        ? services.projects.merge(bot)
        : { error: "That isn't a task bot." };
    },

    askToUpdateBranch: (botId) => {
      const bot = store.bots.get(botId);
      if (bot && isTaskBot(bot)) {
        services.projects.requestUpdate(bot);
      }
    },

    retry: (conversationId) => runner.onUserMessage(conversationId, ""),

    changes: async (botId) => {
      const bot = store.bots.get(botId);
      if (!bot?.projectId) {
        return null;
      }
      const folder = services.workspaceFor(bot).root;
      return changesSince(
        folder,
        isTaskBot(bot) ? await services.projects.diffBase(bot) : "HEAD"
      );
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
      if (!conversation) {
        return;
      }
      const updated = { ...conversation, ...patch };
      if (patch.pinned !== undefined && patch.pinned !== conversation.pinned) {
        updated.pinnedAt = patch.pinned ? Date.now() : undefined;
      }
      store.conversations.put(updated);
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
      // The bot that asked gets the answer, even in a group.
      runner.answer(item.botId, item.conversationId);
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

    // The human's tapback: no bot wakes for it, and bots read it next turn.
    react: (itemId, emoji) => {
      const chosen = emoji === null ? null : firstEmoji(emoji);
      if (emoji === null || chosen) {
        chat.react(itemId, { emoji: chosen });
      }
    },

    // Messages' "any emoji" opens the Mac's emoji picker. A test run's window
    // stays out of sight, so the panel (which would come to the front) doesn't open.
    showEmojiPanel: () => {
      if (!background) {
        app.showEmojiPanel();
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
      const watch = draft.watch ? watchCommands(draft.watch) : existing?.watch;
      const problem = draft.watch && watchProblemFor(draft.botId, watch ?? []);
      if (problem) {
        throw new Error(problem);
      }
      const routine = store.routines.put({
        // What it last saw stays with it.
        ...existing,
        id: existing?.id ?? randomUUID(),
        botId: draft.botId,
        name: draft.name,
        instructions: draft.instructions,
        cron: draft.cron,
        enabled: draft.enabled ?? existing?.enabled ?? true,
        lastRunAt: existing?.lastRunAt ?? null,
        createdAt: existing?.createdAt ?? Date.now(),
        // The bot's notes stay unless the human edited or cleared them.
        state:
          draft.state === undefined
            ? existing?.state
            : draft.state?.trim() || undefined,
        watch: watch?.length ? watch : undefined,
        light: draft.light ?? existing?.light,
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

    checkWatch: (botId, watch) => watchProblemFor(botId, watchCommands(watch)),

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
    hostSkills: async () => {
      const { skills, skipped } = await hostSkills.rescan();
      return {
        skills: skills.map(({ dir: _dir, ...skill }) => skill),
        skipped,
      };
    },
    // By name, from the latest scan: the renderer never hands main a path to open.
    openHostSkill: async (name) => {
      const { skills } = await hostSkills.current();
      const skill = skills.find(
        (candidate) => candidate.name.toLowerCase() === name.toLowerCase()
      );
      if (skill) {
        await shell.openPath(skill.dir);
      }
    },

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
      const { provider, model } = modelFor(store.settings());
      const draft = await draftSkill(
        (request) => services.engines[provider].complete({ model, ...request }),
        goal,
        steps
      );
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

    choosePhoto: services.profile.choosePhoto,
    setPhoto: services.profile.setPhoto,
    fetchGitHubPhoto: services.profile.fetchGitHubPhoto,
    removePhoto: services.profile.removePhoto,
    ...createDataControls(services, runner),
    ...createModControls(services.mods),
    ...createPackControls(services, runner),
    ...createDeveloperControls(),
    ...hooks.alwaysOn,
  };
}
