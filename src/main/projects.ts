import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { addBot, freshMark, removeBot } from "@/bots";
import {
  branchTaken,
  createWorktree,
  hasNewCommits,
  inspectRepo,
  isClean,
  isMergedLocally,
  mergeIntoBase,
  pullRequestState,
  remoteUrl,
  removeWorktree,
} from "@/git";
import type { Services } from "@/services";
import type { Bot, BotTask, Project } from "@/shared/types";
import { directConversationId } from "@/store";

// A project is a git repo with a chief. The chief spawns temporary task bots,
// each on its own branch and worktree; once their work is merged they retire.

const NON_SLUG = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;

/** "Fix the login redirect bug!" → "fix-the-login-redirect". */
export function taskSlug(text: string) {
  const words = text
    .toLowerCase()
    .replace(NON_SLUG, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 4);
  return words.join("-").replace(EDGE_DASHES, "").slice(0, 40) || "task";
}

export type TaskBot = Bot & { task: BotTask; projectId: string };
export const isTaskBot = (bot: Bot): bot is TaskBot =>
  bot.task !== undefined && bot.projectId !== undefined;

type Deps = Pick<Services, "store" | "chat" | "screens" | "syncRoutines">;

export function createProjects(
  deps: Deps,
  worktreesRoot: string,
  stopBot: (botId: string) => void
) {
  const { store, chat } = deps;
  const projectOf = (bot: Bot) =>
    bot.projectId ? store.projects.get(bot.projectId) : undefined;
  const taskBotsOf = (projectId: string) =>
    store.bots
      .all()
      .filter(isTaskBot)
      .filter((bot) => bot.projectId === projectId);
  /** Names claimed by spawns still setting up their worktree. */
  const reserved = new Set<string>();
  /** Task bots being retired right now, so overlapping checks don't retire one twice. */
  const retiring = new Set<string>();

  /** Patches the stored bot (not a copy taken before a slow git or gh call). */
  function setTask(botId: string, patch: Partial<BotTask>) {
    const latest = store.bots.get(botId);
    if (latest && isTaskBot(latest)) {
      store.bots.put({ ...latest, task: { ...latest.task, ...patch } });
    }
  }

  /** Remembers that a task bot has made work of its own, which is what "merged" is measured against. */
  async function noteWork(bot: TaskBot) {
    const project = projectOf(bot);
    if (
      !bot.task.hasWork &&
      project &&
      (await hasNewCommits(bot.task.worktreePath, project.baseBranch))
    ) {
      setTask(bot.id, { hasWork: true });
      return true;
    }
    return bot.task.hasWork === true;
  }

  /** Retires a task bot: its worktree and branch go, a note stays in the chief's chat. */
  async function retire(bot: TaskBot, outcome: "merged" | "discarded") {
    if (retiring.has(bot.id)) {
      return;
    }
    retiring.add(bot.id);
    try {
      const project = projectOf(bot);
      stopBot(bot.id);
      deps.screens.close(bot.id);
      if (project) {
        await removeWorktree(
          project.repoPath,
          bot.task.worktreePath,
          bot.task.branch
        );
      }
      chat.post({
        kind: "event",
        conversationId: directConversationId(bot.task.chiefId),
        botId: bot.task.chiefId,
        icon: "retire",
        text:
          outcome === "merged"
            ? `${bot.name} was merged and retired`
            : `${bot.name} was discarded`,
        detail: [bot.task.description, bot.task.prUrl]
          .filter(Boolean)
          .join("\n"),
      });
      removeBot(store, bot.id);
      deps.syncRoutines();
    } finally {
      retiring.delete(bot.id);
    }
  }

  /** A pull request closed without merging sends the task back to work; both chats hear about it. */
  function closedUnmerged(botId: string) {
    const latest = store.bots.get(botId);
    if (!(latest && isTaskBot(latest))) {
      return;
    }
    const url = latest.task.prUrl ?? "";
    setTask(botId, { status: "working", prUrl: null });
    for (const [conversationId, text] of [
      [
        directConversationId(latest.task.chiefId),
        `${latest.name}'s pull request was closed without merging`,
      ],
      [
        directConversationId(latest.id),
        "Your pull request was closed without merging",
      ],
    ] as const) {
      chat.post({
        kind: "event",
        conversationId,
        botId: latest.id,
        icon: "git",
        text,
        detail: url,
      });
    }
  }

  /** Picks a branch-safe name that no bot, spawn in progress, branch or leftover folder uses. */
  async function freeSlug(project: Project, wanted: string) {
    const names = new Set([
      ...store.bots.all().map((other) => other.name),
      ...reserved,
    ]);
    const base = taskSlug(wanted);
    for (let n = 1; ; n++) {
      const slug = n === 1 ? base : `${base}-${n}`;
      const folder = join(
        worktreesRoot,
        `${project.name}-${project.id.slice(0, 8)}`,
        slug
      );
      const free = !(
        names.has(slug) ||
        existsSync(folder) ||
        // biome-ignore lint/performance/noAwaitInLoops: names are tried in order until one is free.
        (await branchTaken(project.repoPath, `ngb/${slug}`))
      );
      // A parallel spawn may have reserved it while we checked git.
      if (free && !reserved.has(slug)) {
        return slug;
      }
    }
  }

  return {
    taskBotsOf,
    retire,
    noteWork,

    /** Adds a repo (or returns the existing project for it) with a fresh chief. */
    async add(path: string) {
      const repo = await inspectRepo(path);
      const existing = store.projects
        .all()
        .find((candidate) => candidate.repoPath === repo.root);
      if (existing) {
        return {
          project: existing,
          chief: store.bots.get(existing.chiefBotId),
          isNew: false,
        };
      }
      const id = randomUUID();
      const { bot: chief } = addBot(store, {
        name: `${repo.name} Chief`,
        role: `Leads ${repo.name}`,
        instructions: "",
        mark: freshMark(store, "drop"),
        projectId: id,
      });
      const project: Project = {
        id,
        name: repo.name,
        repoPath: repo.root,
        baseBranch: repo.baseBranch,
        remote: repo.remote,
        chiefBotId: chief.id,
        createdAt: Date.now(),
      };
      store.projects.put(project);
      return { project, chief, isNew: true };
    },

    /** Creates a task bot with its own branch and worktree. The caller decides when it starts. */
    async spawn(
      chief: Bot,
      description: string,
      name?: string
    ): Promise<TaskBot> {
      const found = projectOf(chief);
      if (!found) {
        throw new Error("Only a project's chief can spawn task bots.");
      }
      // A remote may have been added since the project was; look again.
      const project = store.projects.put({
        ...found,
        remote: await remoteUrl(found.repoPath),
      });
      const slug = await freeSlug(project, name || description);
      reserved.add(slug);
      try {
        const branch = `ngb/${slug}`;
        const worktreePath = join(
          worktreesRoot,
          `${project.name}-${project.id.slice(0, 8)}`,
          slug
        );
        const startCommit = await createWorktree(
          project.repoPath,
          branch,
          project.baseBranch,
          worktreePath
        );
        const { bot } = addBot(store, {
          name: slug,
          role: "Task bot",
          instructions: "",
          mark: freshMark(store),
          // Task bots think with whatever model their chief uses.
          model: chief.model,
          projectId: project.id,
          task: {
            description,
            branch,
            worktreePath,
            startCommit,
            chiefId: chief.id,
            status: "working",
            prUrl: null,
          },
        });
        return bot as TaskBot;
      } finally {
        reserved.delete(slug);
      }
    },

    setTask: (bot: TaskBot, patch: Partial<BotTask>) => setTask(bot.id, patch),

    /** Merges a task bot's committed branch into the base branch in the user's checkout, then retires it. */
    async merge(bot: TaskBot): Promise<{ ok: true } | { error: string }> {
      const project = projectOf(bot);
      if (!project) {
        return { error: "That task bot's project is gone." };
      }
      // Retiring removes the worktree, so anything not committed would be lost.
      if (!(await isClean(bot.task.worktreePath))) {
        return {
          error: `${bot.name} has changes that aren't committed yet. Ask it to commit them first.`,
        };
      }
      if (!(await noteWork(bot))) {
        return {
          error: `${bot.name} hasn't committed any work yet, so there's nothing to merge.`,
        };
      }
      try {
        await mergeIntoBase(
          project.repoPath,
          bot.task.branch,
          project.baseBranch,
          `Merge ${bot.task.branch}: ${bot.name}`
        );
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
      await retire(bot, "merged");
      return { ok: true };
    },

    /** Removes a project: its task bots are discarded and its chief removed. The repo itself is untouched. */
    async remove(project: Project) {
      await Promise.all(
        taskBotsOf(project.id).map((bot) => retire(bot, "discarded"))
      );
      stopBot(project.chiefBotId);
      deps.screens.close(project.chiefBotId);
      removeBot(store, project.chiefBotId);
      store.projects.delete(project.id);
      deps.syncRoutines();
    },

    /**
     * Retires every task bot whose work has landed on the base branch. A bot with
     * uncommitted changes is left alone: removing its worktree would lose them.
     */
    async checkMerges() {
      const checks = store.projects.all().flatMap((project) =>
        taskBotsOf(project.id).map(async (bot) => {
          const { task } = bot;
          if (task.prUrl) {
            const state = await pullRequestState(task.worktreePath, task.prUrl);
            if (state === "MERGED" && (await isClean(task.worktreePath))) {
              await retire(bot, "merged");
            } else if (state === "CLOSED") {
              closedUnmerged(bot.id);
            }
            return;
          }
          const hadWork = await noteWork(bot);
          if (
            (await isMergedLocally(
              project.repoPath,
              task.branch,
              project.baseBranch,
              hadWork
            )) &&
            (await isClean(task.worktreePath))
          ) {
            await retire(bot, "merged");
          }
        })
      );
      await Promise.allSettled(checks);
    },
  };
}

export type Projects = ReturnType<typeof createProjects>;
