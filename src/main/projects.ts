import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createAutoMerge } from "@/auto-merge";
import { addBot, freshMark, removeBot } from "@/bots";
import type { DigestTask } from "@/digest";
import {
  composeDigest,
  digestDue,
  SHIPPED_KEEP_MS,
  standupDue,
} from "@/digest";
import {
  branchTaken,
  commitsBehind,
  createWorktree,
  forkPoint,
  hasNewCommits,
  inspectRepo,
  isClean,
  isMergedLocally,
  MergeConflictError,
  mergeInProgress,
  mergeIntoBase,
  pullRequestState,
  remoteUrl,
  removeWorktree,
  updateBranch,
} from "@/git";
import { readRepoFacts } from "@/repo-knowledge";
import type { Services } from "@/services";
import {
  maxTaskBotsOf,
  stageLabel,
  taskStage,
  taskTitle,
} from "@/shared/policy";
import type {
  Bot,
  BotTask,
  Project,
  QueuedTask,
  ShippedTask,
} from "@/shared/types";
import { directConversationId } from "@/store";
import { takeStartable } from "@/task-queue";
import { teammatesOf } from "@/teammates";

// A project is a git repo with a chief. The chief spawns temporary task bots,
// each on its own branch and worktree; once their work is merged they retire.
// A project runs a few task bots at once and queues the rest, merges what the
// chief approves when the human's policy allows, and tells the human in
// digests rather than once per task.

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

/** A task to take on: what a task bot needs, a short title, and maybe a name for it. */
export type TaskDraft = Pick<QueuedTask, "title" | "description" | "name">;

type Deps = Pick<
  Services,
  "store" | "chat" | "screens" | "syncRoutines" | "terminal"
>;

/** What projects need from the runner, which is created after them. */
export type ProjectHooks = {
  stopBot: (botId: string) => void;
  /** Starts a bot's turn in its own chat without anyone waiting on it. */
  wake: (botId: string, trigger: string) => void;
  /** Whether a bot has no turn running or waiting. */
  isIdle: (botId: string) => boolean;
};

export function createProjects(
  deps: Deps,
  worktreesRoot: string,
  hooks: ProjectHooks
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
  /** Queued tasks being set up, per project: they hold a slot before their bot exists. */
  const starting = new Map<string, number>();

  /** Patches the stored bot (not a copy taken before a slow git or gh call). */
  function setTask(botId: string, patch: Partial<BotTask>) {
    const latest = store.bots.get(botId);
    if (latest && isTaskBot(latest)) {
      store.bots.put({ ...latest, task: { ...latest.task, ...patch } });
    }
  }

  /** Patches the stored project, read just before writing so nothing done meanwhile is lost. */
  function patchProject(
    projectId: string,
    patch: (project: Project) => Partial<Project>
  ) {
    const latest = store.projects.get(projectId);
    return latest
      ? store.projects.put({ ...latest, ...patch(latest) })
      : undefined;
  }

  /** A line in the chief's chat. */
  const noteForChief = (
    project: Project,
    note: { icon: "git" | "retire" | "spawn"; text: string; detail?: string },
    targetBotId?: string
  ) =>
    chat.post({
      kind: "event",
      conversationId: directConversationId(project.chiefBotId),
      botId: project.chiefBotId,
      ...note,
      ...(targetBotId ? { targetBotId } : {}),
    });

  /**
   * The chief telling the human something. Unlike its work in between, this
   * marks the chat unread and notifies: digests and exceptions only.
   */
  const chiefSays = (project: Project, text: string) =>
    chat.post({
      kind: "bot",
      conversationId: directConversationId(project.chiefBotId),
      botId: project.chiefBotId,
      text,
    });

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

  /** Notes how far each of a project's task bots has fallen behind its base branch. */
  async function trackBase(project: Project) {
    await Promise.all(
      taskBotsOf(project.id).map(async (bot) => {
        const behind = await commitsBehind(
          bot.task.worktreePath,
          project.baseBranch
        );
        if (behind !== (bot.task.behind ?? 0)) {
          setTask(bot.id, { behind });
        }
      })
    );
  }

  /**
   * Catches a task bot's card up after a stretch of its work: how far behind
   * its base it is, and whether it's waiting to be merged (it has committed
   * work and isn't partway through a merge). Work that's newly done needs a
   * fresh review, and frees a slot for the queue.
   */
  async function settle(bot: TaskBot) {
    const project = projectOf(bot);
    if (!project) {
      return;
    }
    const [hasWork, merging, behind] = await Promise.all([
      noteWork(bot),
      mergeInProgress(bot.task.worktreePath),
      commitsBehind(bot.task.worktreePath, project.baseBranch),
    ]);
    const latest = store.bots.get(bot.id);
    const done = hasWork && !merging && latest?.task?.status !== "review";
    setTask(bot.id, {
      behind,
      ...(done
        ? {
            status: "review",
            settledAt: Date.now(),
            review: undefined,
            blocker: undefined,
          }
        : {}),
    });
    if (done) {
      await fillSlots(project.id);
    }
  }

  /** A task bot reported it needs a decision: it waits, and its slot goes to the queue. */
  async function block(bot: TaskBot, blocker: string) {
    setTask(bot.id, {
      status: "blocked",
      blocker,
      settledAt: Date.now(),
      review: undefined,
      autoMerge: undefined,
    });
    await fillSlots(bot.projectId);
  }

  /** Back to work (fixes, a branch update, a closed pull request): the last review no longer applies. */
  function backToWork(botId: string, patch: Partial<BotTask> = {}) {
    setTask(botId, {
      status: "working",
      review: undefined,
      autoMerge: undefined,
      blocker: undefined,
      ...patch,
    });
  }

  /** Retires a task bot unless it has uncommitted work its worktree would take with it. */
  async function checkMerged(project: Project, bot: TaskBot) {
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
  }

  /** Keeps a merge for digests and standups, dropping ones older than a few days. */
  function recordShipped(project: Project, bot: TaskBot) {
    const now = Date.now();
    const shipped: ShippedTask = {
      name: bot.name,
      title: taskTitle(bot.task),
      ...(bot.task.prUrl ? { url: bot.task.prUrl } : {}),
      ...(bot.task.review ? { risk: bot.task.review.risk } : {}),
      // Only the app sets autoMerge; anything else merged was the human's doing.
      by: bot.task.autoMerge ? "policy" : "human",
      at: now,
    };
    patchProject(project.id, (latest) => ({
      shipped: [
        ...(latest.shipped ?? []).filter(
          (entry) => now - entry.at < SHIPPED_KEEP_MS
        ),
        shipped,
      ],
    }));
    return shipped;
  }

  /**
   * Retires a task bot: its worktree and branch go, a note stays in the
   * chief's chat, and its slot goes to the next queued task. A merge under the
   * project's policy is recorded as such, since the human didn't do it.
   */
  async function retire(bot: TaskBot, outcome: "merged" | "discarded") {
    if (retiring.has(bot.id)) {
      return;
    }
    retiring.add(bot.id);
    try {
      // The latest copy: a review or an auto-merge may have landed since the caller read it.
      const latest = store.bots.get(bot.id);
      const current = latest && isTaskBot(latest) ? latest : bot;
      const project = projectOf(current);
      hooks.stopBot(current.id);
      deps.screens.close(current.id);
      if (project) {
        await removeWorktree(
          project.repoPath,
          current.task.worktreePath,
          current.task.branch
        );
      }
      const shipped =
        project && outcome === "merged"
          ? recordShipped(project, current)
          : null;
      const { review } = current.task;
      chat.post({
        kind: "event",
        conversationId: directConversationId(current.task.chiefId),
        botId: current.task.chiefId,
        icon: "retire",
        text:
          shipped?.by === "policy"
            ? `Auto-merged ${current.name}${review ? ` · ${review.risk} risk` : ""}`
            : outcome === "merged"
              ? `${current.name} was merged and retired`
              : `${current.name} was discarded`,
        detail: [
          current.task.description,
          review ? `Risk: ${review.risk}. ${review.reason}` : "",
          current.task.prUrl,
        ]
          .filter(Boolean)
          .join("\n"),
      });
      removeBot(store, current.id);
      deps.syncRoutines();
      if (project) {
        await fillSlots(project.id);
      }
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
    backToWork(botId, { prUrl: null });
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

  /** Creates a task bot with its own branch and worktree. The caller decides when it starts. */
  async function spawn(chief: Bot, draft: TaskDraft): Promise<TaskBot> {
    const found = projectOf(chief);
    if (!found) {
      throw new Error("Only a project's chief can spawn task bots.");
    }
    // A remote may have been added since the project was, and the repo's commands may have changed.
    const remote = await remoteUrl(found.repoPath);
    const project =
      patchProject(found.id, () => ({
        remote,
        commands: readRepoFacts(found.repoPath).commands,
      })) ?? found;
    const slug = await freeSlug(project, draft.name || draft.title);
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
          description: draft.description,
          title: draft.title,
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
  }

  /** Spawns a queued task's bot and sets it to work; the chief's chat notes it. */
  async function start(project: Project, draft: QueuedTask) {
    const chief = store.bots.get(project.chiefBotId);
    if (!chief) {
      return null;
    }
    try {
      const bot = await spawn(chief, draft);
      noteForChief(
        project,
        {
          icon: "spawn",
          text: `Spawned ${bot.name}`,
          detail: draft.description,
        },
        bot.id
      );
      hooks.wake(
        bot.id,
        `[${chief.name} assigned you this task. Start now.]\n${draft.description}`
      );
      return bot;
    } catch (error) {
      noteForChief(project, {
        icon: "git",
        text: `Couldn't start "${draft.title}"`,
        detail: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Starts queued tasks while the project has free slots. Counting and taking
   * from the queue happen together, before anything is awaited, so two calls
   * at once can't start more than the limit.
   */
  async function fillSlots(projectId: string) {
    const project = store.projects.get(projectId);
    if (!project?.queue?.length) {
      return [];
    }
    const active =
      taskBotsOf(projectId).filter((bot) => bot.task.status === "working")
        .length + (starting.get(projectId) ?? 0);
    const { start: next, waiting } = takeStartable(
      project.queue,
      maxTaskBotsOf(project),
      active
    );
    if (next.length === 0) {
      return [];
    }
    patchProject(projectId, () => ({ queue: waiting }));
    starting.set(projectId, (starting.get(projectId) ?? 0) + next.length);
    // One at a time, so they start (and show up in the chief's chat) in queue order.
    const started: { taskId: string; bot: TaskBot }[] = [];
    for (const task of next) {
      try {
        // biome-ignore lint/performance/noAwaitInLoops: queue order is the point.
        const bot = await start(project, task);
        if (bot) {
          started.push({ taskId: task.id, bot });
        }
      } finally {
        starting.set(projectId, (starting.get(projectId) ?? 1) - 1);
      }
    }
    return started;
  }

  /** The project's task bots, as a digest reads them. */
  const digestTasks = (project: Project): DigestTask[] =>
    taskBotsOf(project.id).map(({ name, task }) => ({
      name,
      title: taskTitle(task),
      stage: taskStage(task, project),
      label: stageLabel(task, project),
      risk: task.review?.risk,
      reason: task.review?.reason,
      url: task.prUrl,
      blocker: task.blocker,
      settledAt: task.settledAt,
    }));

  /**
   * Sends the human one digest once a batch settles: nothing working, queued
   * or on its way in, and the chief done with its turn. Only then, so a batch
   * of thirty is one message instead of thirty.
   */
  function sendDigestIfDue(projectId: string) {
    const project = store.projects.get(projectId);
    if (!(project && hooks.isIdle(project.chiefBotId))) {
      return;
    }
    const since = project.digestedAt ?? project.createdAt;
    const tasks = digestTasks(project);
    const shipped = (project.shipped ?? []).filter((task) => task.at > since);
    const queued = project.queue?.length ?? 0;
    if (!digestDue({ tasks, queued, shipped, since })) {
      return;
    }
    patchProject(projectId, () => ({ digestedAt: Date.now() }));
    chiefSays(
      project,
      composeDigest({
        kind: "batch",
        projectName: project.name,
        shipped,
        tasks,
        queued,
      })
    );
  }

  /**
   * The morning standup: what shipped since the last one, what's waiting on
   * the human, what's stuck and what's in flight. Skipped when nothing
   * happened, and put off while the chief is mid-turn.
   */
  function sendStandupIfDue(project: Project, now: Date) {
    const last = project.standupAt ?? project.createdAt;
    if (
      project.standup === false ||
      !standupDue(now, last) ||
      !hooks.isIdle(project.chiefBotId)
    ) {
      return;
    }
    const tasks = digestTasks(project);
    const shipped = (project.shipped ?? []).filter((task) => task.at > last);
    const queued = project.queue?.length ?? 0;
    patchProject(project.id, () => ({
      standupAt: now.getTime(),
      digestedAt: now.getTime(),
    }));
    if (shipped.length + tasks.length + queued === 0) {
      return;
    }
    chiefSays(
      project,
      composeDigest({
        kind: "standup",
        projectName: project.name,
        shipped,
        tasks,
        queued,
      })
    );
  }

  /**
   * Merges a task bot's committed branch into the base branch in the user's
   * checkout, then retires it. On conflicts nothing is merged, and the
   * conflicted files come back so the bot can be asked to update its branch.
   */
  async function merge(
    bot: TaskBot
  ): Promise<{ ok: true } | { error: string; conflicts?: string[] }> {
    const project = projectOf(bot);
    if (!project) {
      return { error: "That task bot's project is gone." };
    }
    // Retiring removes the worktree, so anything not committed would be lost.
    if (!(await isClean(bot.task.worktreePath))) {
      return {
        error: (await mergeInProgress(bot.task.worktreePath))
          ? `${bot.name} is partway through updating its branch. Let it finish the merge and commit first.`
          : `${bot.name} has changes that aren't committed yet. Ask it to commit them first.`,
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
      if (error instanceof MergeConflictError) {
        const base = project.baseBranch;
        return {
          error: `${bot.name}'s branch conflicts with ${base} in ${error.files.join(", ")}, so nothing was merged. It needs to bring in the latest ${base} and resolve the conflicts first.`,
          conflicts: error.files,
        };
      }
      return {
        error: error instanceof Error ? error.message : String(error),
      };
    }
    await retire(bot, "merged");
    // The base moved on, so the project's other task bots are behind now.
    await trackBase(project);
    return { ok: true };
  }

  const autoMerge = createAutoMerge({
    store,
    terminal: deps.terminal,
    wake: hooks.wake,
    projectOf,
    setTask,
    backToWork,
    merge,
    retire,
    noteForChief,
    chiefSays,
    settled: (projectId) => sendDigestIfDue(projectId),
  });

  return {
    taskBotsOf,
    retire,
    noteWork,
    settle,
    block,
    merge,
    patchProject,
    ...autoMerge,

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
          isNew: false as const,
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
      const facts = readRepoFacts(repo.root);
      const project: Project = {
        id,
        name: repo.name,
        repoPath: repo.root,
        baseBranch: repo.baseBranch,
        remote: repo.remote,
        chiefBotId: chief.id,
        commands: facts.commands,
        createdAt: Date.now(),
      };
      store.projects.put(project);
      return { project, chief, isNew: true as const, facts };
    },

    /**
     * Takes on tasks: each starts now if the project has a free slot, or waits
     * in the queue. Returns what became of these ones.
     */
    async enqueue(chief: Bot, drafts: TaskDraft[]) {
      const project = projectOf(chief);
      if (!project || project.chiefBotId !== chief.id) {
        throw new Error("Only a project's chief can take on tasks.");
      }
      const queued: QueuedTask[] = drafts.map((draft) => ({
        ...draft,
        id: randomUUID(),
        queuedAt: Date.now(),
      }));
      patchProject(project.id, (latest) => ({
        queue: [...(latest.queue ?? []), ...queued],
      }));
      const ids = new Set(queued.map((task) => task.id));
      const startedNow = await fillSlots(project.id);
      const queue = store.projects.get(project.id)?.queue ?? [];
      const waiting = queue.filter((task) => ids.has(task.id));
      return {
        started: startedNow
          .filter(({ taskId }) => ids.has(taskId))
          .map(({ bot }) => bot),
        waiting,
        /** Queued tasks from before these, which start first. */
        ahead: queue.length - waiting.length,
      };
    },

    /** Drops a task from the queue before it starts. */
    unqueue(projectId: string, taskId: string) {
      let dropped: QueuedTask | undefined;
      patchProject(projectId, (latest) => {
        dropped = latest.queue?.find((task) => task.id === taskId);
        return {
          queue: (latest.queue ?? []).filter((task) => task !== dropped),
        };
      });
      return dropped;
    },

    fillSlots,

    /** After a policy change: start more if the limit went up, merge what's now allowed. */
    async policyChanged(projectId: string) {
      await fillSlots(projectId);
      const project = store.projects.get(projectId);
      if (project) {
        await autoMerge.reapply(project);
      }
    },

    setTask: (bot: TaskBot, patch: Partial<BotTask>) => setTask(bot.id, patch),
    backToWork,

    /** Where a task bot's own changes start, so a review of them leaves out whatever came in from the base. */
    async diffBase(bot: TaskBot) {
      const project = projectOf(bot);
      const fork =
        project && (await forkPoint(bot.task.worktreePath, project.baseBranch));
      return fork || bot.task.startCommit;
    },

    /** Merges the latest base into a task bot's branch (see updateBranch in git.ts). */
    async updateBranch(bot: TaskBot) {
      const project = projectOf(bot);
      if (!project) {
        throw new Error("This task's project is gone.");
      }
      const update = await updateBranch(
        bot.task.worktreePath,
        project.baseBranch
      );
      setTask(bot.id, {
        behind: await commitsBehind(bot.task.worktreePath, project.baseBranch),
      });
      return update;
    },

    /**
     * The human asked a task bot to bring its branch up to date after a merge
     * conflicted, so it's back to work. Returns what to wake it with.
     */
    requestUpdate(bot: TaskBot) {
      const base = projectOf(bot)?.baseBranch ?? "the base branch";
      const human = store.settings().userName || "The human";
      backToWork(bot.id);
      chat.post({
        kind: "event",
        conversationId: directConversationId(bot.id),
        // The human's doing, not the bot's, so it reads as a note from outside in its history.
        botId: null,
        icon: "git",
        text: `Asked ${bot.name} to update its branch with ${base}`,
      });
      return `[${human} tried to merge your branch into ${base}, but it conflicts. Run update_branch to bring in the latest ${base}, resolve the conflicts, run the tests again, commit, then report_to_chief with status done.]`;
    },

    /** Removes a project: its task bots are discarded, its chief and teammates removed. The repo itself is untouched. */
    async remove(project: Project) {
      // Nothing queued may start while the task bots are being discarded.
      patchProject(project.id, () => ({ queue: [] }));
      await Promise.all(
        taskBotsOf(project.id).map((bot) => retire(bot, "discarded"))
      );
      for (const teammate of teammatesOf(store, project)) {
        hooks.stopBot(teammate.id);
        deps.screens.close(teammate.id);
        removeBot(store, teammate.id);
      }
      hooks.stopBot(project.chiefBotId);
      deps.screens.close(project.chiefBotId);
      removeBot(store, project.chiefBotId);
      store.projects.delete(project.id);
      deps.syncRoutines();
    },

    /** A bot finished everything it had to do. A chief going quiet may mean a batch just settled. */
    wentIdle(botId: string) {
      const project = store.projects
        .all()
        .find((candidate) => candidate.chiefBotId === botId);
      if (project) {
        sendDigestIfDue(project.id);
      }
    },

    /**
     * The regular sweep: retires task bots whose work has landed, notes how far
     * behind the rest are, moves auto-merges along, starts queued work, and
     * sends any digest or standup that's due. A bot with uncommitted changes
     * is left alone: removing its worktree would lose them.
     */
    async checkMerges() {
      const now = new Date();
      await Promise.allSettled(
        store.projects.all().map(async (project) => {
          await Promise.allSettled(
            taskBotsOf(project.id).map((bot) => checkMerged(project, bot))
          );
          await trackBase(project);
          await autoMerge.watch(project);
          await fillSlots(project.id);
          const latest = store.projects.get(project.id);
          if (latest) {
            sendDigestIfDue(latest.id);
            sendStandupIfDue(latest, now);
          }
        })
      );
    },
  };
}

export type Projects = ReturnType<typeof createProjects>;
