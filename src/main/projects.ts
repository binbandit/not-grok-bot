import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { addBot, freshMark, removeBot } from "@/bots";
import {
  createWorktree,
  inspectRepo,
  isMergedLocally,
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
  stop: (conversationId: string) => void
) {
  const { store, chat } = deps;
  const projectOf = (bot: Bot) =>
    bot.projectId ? store.projects.get(bot.projectId) : undefined;
  const taskBotsOf = (projectId: string) =>
    store.bots
      .all()
      .filter(isTaskBot)
      .filter((bot) => bot.projectId === projectId);

  /** Retires a task bot: its worktree and branch go, a note stays in the chief's chat. */
  async function retire(bot: TaskBot, outcome: "merged" | "discarded") {
    const project = projectOf(bot);
    stop(directConversationId(bot.id));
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
      detail: [bot.task.description, bot.task.prUrl].filter(Boolean).join("\n"),
    });
    removeBot(store, bot.id);
    deps.syncRoutines();
  }

  /** A pull request closed without merging sends the task back to work; both chats hear about it. */
  function closedUnmerged(bot: TaskBot) {
    const url = bot.task.prUrl ?? "";
    store.bots.put({
      ...bot,
      task: { ...bot.task, status: "working", prUrl: null },
    });
    for (const [conversationId, text] of [
      [
        directConversationId(bot.task.chiefId),
        `${bot.name}'s pull request was closed without merging`,
      ],
      [
        directConversationId(bot.id),
        "Your pull request was closed without merging",
      ],
    ] as const) {
      chat.post({
        kind: "event",
        conversationId,
        botId: bot.id,
        icon: "git",
        text,
        detail: url,
      });
    }
  }

  return {
    taskBotsOf,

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
      const taken = new Set(store.bots.all().map((other) => other.name));
      const base = taskSlug(name || description);
      let slug = base;
      for (let n = 2; taken.has(slug); n++) {
        slug = `${base}-${n}`;
      }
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
    },

    retire,

    /** Patches the stored bot (not a stale copy from the start of a turn). */
    setTask(bot: TaskBot, patch: Partial<BotTask>) {
      const latest = store.bots.get(bot.id);
      if (latest && isTaskBot(latest)) {
        store.bots.put({ ...latest, task: { ...latest.task, ...patch } });
      }
    },

    /** Removes a project: its task bots are discarded and its chief removed. The repo itself is untouched. */
    async remove(project: Project) {
      await Promise.all(
        taskBotsOf(project.id).map((bot) => retire(bot, "discarded"))
      );
      stop(directConversationId(project.chiefBotId));
      removeBot(store, project.chiefBotId);
      store.projects.delete(project.id);
      deps.syncRoutines();
    },

    /** Retires every task bot whose work has landed on the base branch. */
    async checkMerges() {
      const checks = store.projects.all().flatMap((project) =>
        taskBotsOf(project.id).map(async (bot) => {
          const { task } = bot;
          if (!task.prUrl) {
            if (
              await isMergedLocally(
                project.repoPath,
                task.branch,
                project.baseBranch,
                task.startCommit
              )
            ) {
              await retire(bot, "merged");
            }
            return;
          }
          const state = await pullRequestState(task.worktreePath, task.prUrl);
          if (state === "MERGED") {
            await retire(bot, "merged");
          } else if (state === "CLOSED") {
            closedUnmerged(bot);
          }
        })
      );
      await Promise.allSettled(checks);
    },
  };
}

export type Projects = ReturnType<typeof createProjects>;
