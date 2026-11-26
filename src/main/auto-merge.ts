import { checksRunUnasked } from "@/agent/approvals";
import type { Terminal } from "@/computer/terminal";
import {
  isClean,
  mergePullRequest,
  pullRequestChecks,
  pullRequestConflicts,
} from "@/git";
import type { TaskBot } from "@/projects";
import { mergeDecision } from "@/shared/policy";
import type { BotTask, Project, RepoCommands, Risk } from "@/shared/types";
import type { Store } from "@/store";

// The chief reviews each task bot's work and gives it a risk. What happens
// next is the project's merge policy: wait for the human, merge once its
// checks pass, or merge straight away. High-risk work always waits. Every
// merge the app makes is recorded in the chief's chat, and none notifies.

/** The checks a repo without CI runs before an auto-merge, cheapest first. */
const LOCAL_CHECKS: (keyof RepoCommands)[] = ["typecheck", "lint", "test"];
const CHECK_TIMEOUT_MS = 15 * 60_000;
const OUTPUT_TAIL = 3000;

type Context = {
  store: Store;
  terminal: Terminal;
  wake: (botId: string, trigger: string) => void;
  projectOf: (bot: TaskBot) => Project | undefined;
  setTask: (botId: string, patch: Partial<BotTask>) => void;
  backToWork: (botId: string) => void;
  /** Merges locally into the base branch, then retires the bot. */
  merge: (
    bot: TaskBot
  ) => Promise<{ ok: true } | { error: string; conflicts?: string[] }>;
  retire: (bot: TaskBot, outcome: "merged") => Promise<void>;
  noteForChief: (
    project: Project,
    note: { icon: "git"; text: string; detail?: string }
  ) => void;
  chiefSays: (project: Project, text: string) => void;
  /** Something in the project just settled; a digest may be due. */
  settled: (projectId: string) => void;
};

export function createAutoMerge(context: Context) {
  const { store } = context;
  /** Task bots whose checks or merge are under way, so overlapping sweeps leave them be. */
  const inFlight = new Set<string>();

  const latest = (botId: string) => {
    const bot = store.bots.get(botId);
    return bot?.task && bot.projectId ? (bot as TaskBot) : undefined;
  };

  /** Hands approved work back to its task bot, which reports again when it's fixed. */
  function sendBack(bot: TaskBot, why: string, ask: string) {
    const project = context.projectOf(bot);
    if (!project) {
      return;
    }
    context.backToWork(bot.id);
    context.noteForChief(project, {
      icon: "git",
      text: `Sent ${bot.name} back: ${why}`,
    });
    const push = project.remote ? `, git push origin ${bot.task.branch}` : "";
    context.wake(
      bot.id,
      `[Your work was approved, but ${why}. ${ask} Then run the tests again, commit${push}, and report_to_chief with status done.]`
    );
  }

  /** Merges approved work now: the pull request on GitHub, or the branch locally. */
  async function mergeNow(bot: TaskBot): Promise<string> {
    const project = context.projectOf(bot);
    if (!project) {
      return "That task bot's project is gone.";
    }
    if (inFlight.has(bot.id)) {
      return `${bot.name} is already being merged.`;
    }
    inFlight.add(bot.id);
    context.setTask(bot.id, { autoMerge: "merging" });
    try {
      const url = bot.task.prUrl;
      if (project.remote && url) {
        let method: string;
        try {
          method = await mergePullRequest(project.repoPath, url);
        } catch (error) {
          if (await pullRequestConflicts(project.repoPath, url)) {
            sendBack(
              bot,
              `its pull request conflicts with ${project.baseBranch}`,
              "Run update_branch and resolve the conflicts."
            );
            return `${bot.name}'s pull request conflicts with ${project.baseBranch}, so it wasn't merged. It's updating its branch and will report back.`;
          }
          return leaveForHuman(
            bot,
            project,
            error instanceof Error ? error.message : String(error)
          );
        }
        // An uncommitted leftover would go with the worktree; the regular sweep retires it once clean.
        const current = latest(bot.id);
        if (current && (await isClean(current.task.worktreePath))) {
          await context.retire(current, "merged");
        }
        return `Merged ${bot.name}'s pull request (${method}).`;
      }
      const result = await context.merge(bot);
      if (!("error" in result)) {
        return `Merged ${bot.task.branch} into ${project.baseBranch}; ${bot.name} retired.`;
      }
      if (result.conflicts) {
        sendBack(
          bot,
          `its branch conflicts with ${project.baseBranch} in ${result.conflicts.join(", ")}`,
          "Run update_branch and resolve the conflicts."
        );
        return `${bot.name}'s branch conflicts with ${project.baseBranch}, so it wasn't merged. It's updating its branch and will report back.`;
      }
      return leaveForHuman(bot, project, result.error);
    } finally {
      inFlight.delete(bot.id);
      context.settled(project.id);
    }
  }

  /** A merge that failed for another reason waits for the human, with the reason in the chief's chat. */
  function leaveForHuman(bot: TaskBot, project: Project, error: string) {
    context.setTask(bot.id, { autoMerge: undefined });
    context.noteForChief(project, {
      icon: "git",
      text: `Couldn't auto-merge ${bot.name}`,
      detail: error,
    });
    return `Couldn't merge ${bot.name}: ${error} It's left for the human to merge.`;
  }

  /** For a repo without CI, "checks pass" means its own typecheck, lint and tests pass in the task's worktree. */
  async function runLocalChecks(bot: TaskBot) {
    const project = context.projectOf(bot);
    if (!project || inFlight.has(bot.id)) {
      return;
    }
    inFlight.add(bot.id);
    const commands = LOCAL_CHECKS.flatMap(
      (check) => project.commands?.[check] ?? []
    );
    let failed: { command: string; output: string } | null = null;
    try {
      if (!(await checksRunUnasked(store, bot, project, commands))) {
        leaveForHuman(
          bot,
          project,
          "Its changes touch the build setup (scripts, build files or toolchain pins), so the app didn't run its checks."
        );
        return;
      }
      for (const command of commands) {
        // biome-ignore lint/performance/noAwaitInLoops: checks run one after another, like CI steps.
        const result = await context.terminal.run(bot.id, command, {
          cwd: bot.task.worktreePath,
          timeoutMs: CHECK_TIMEOUT_MS,
        });
        if (result.exitCode !== 0) {
          failed = { command, output: result.output.slice(-OUTPUT_TAIL) };
          break;
        }
      }
    } finally {
      inFlight.delete(bot.id);
    }
    // It may have been sent back or discarded while the checks ran.
    const current = latest(bot.id);
    if (current?.task.autoMerge !== "checks") {
      return;
    }
    if (failed) {
      sendBack(
        current,
        `\`${failed.command}\` failed before it could merge:\n${failed.output.trim()}\n`,
        "Fix it."
      );
      return;
    }
    await mergeNow(current);
  }

  /** Puts the project's policy to work on a reviewed task. Returns what happened, for the chief. */
  function apply(bot: TaskBot): Promise<string> | string {
    const project = context.projectOf(bot);
    const { review } = bot.task;
    if (!(project && review)) {
      return `${bot.name} hasn't been reviewed.`;
    }
    const human = store.settings().userName || "The human";
    const decision = mergeDecision(project, review.risk, null);
    if (decision.action === "merge") {
      return mergeNow(bot);
    }
    if (decision.action === "check") {
      context.setTask(bot.id, { autoMerge: "checks" });
      if (project.remote) {
        void watchOne(project, bot);
      } else {
        void runLocalChecks(bot);
      }
      return `Approved. ${bot.name} merges once its checks pass.`;
    }
    if (decision.reason === "risk") {
      return review.risk === "high"
        ? `Approved, but it's high risk, so it waits for ${human}. They've been told.`
        : `Approved. This repo only auto-merges low-risk work, so it waits for ${human} and goes in the next digest.`;
    }
    return `Approved. ${human} merges each task here, so it goes in the next digest.`;
  }

  /** Moves one task waiting on its pull request's checks along. */
  async function watchOne(project: Project, bot: TaskBot) {
    const url = bot.task.prUrl;
    if (!url || inFlight.has(bot.id)) {
      return;
    }
    const checks = await pullRequestChecks(project.repoPath, url);
    const current = latest(bot.id);
    if (current?.task.autoMerge !== "checks") {
      return;
    }
    if (checks === "pass") {
      await mergeNow(current);
    } else if (checks === "fail") {
      sendBack(
        current,
        "its pull request's checks failed",
        "See which with gh pr checks, and fix them."
      );
    }
  }

  return {
    /**
     * The chief's verdict on finished work. High-risk work interrupts the
     * human right away; everything else goes by the policy and the digest.
     */
    approve(
      bot: TaskBot,
      risk: Risk,
      reason: string
    ): Promise<string> | string {
      const project = context.projectOf(bot);
      if (!project) {
        return "That task bot's project is gone.";
      }
      if (bot.task.status !== "review") {
        return `${bot.name} isn't done yet (${bot.task.status}). Approve it once it reports done.`;
      }
      if (project.remote && !bot.task.prUrl) {
        return `${bot.name} hasn't opened a pull request yet. Ask it to, then approve it.`;
      }
      const review = { risk, reason, at: Date.now() };
      context.setTask(bot.id, { review });
      context.noteForChief(project, {
        icon: "git",
        text: `Approved ${bot.name} · ${risk} risk`,
        detail: reason,
      });
      if (risk === "high") {
        context.chiefSays(
          project,
          `${bot.name} needs your review: it's high risk. ${reason}${bot.task.prUrl ? `\n${bot.task.prUrl}` : "\nMerge it from its details, or tell me to."}`
        );
      }
      return apply({ ...bot, task: { ...bot.task, review } });
    },

    /** After a policy change, approved work the new policy allows merges now. */
    async reapply(project: Project) {
      const reviewed = store.bots
        .all()
        .filter(
          (bot): bot is TaskBot =>
            bot.projectId === project.id &&
            bot.task?.status === "review" &&
            bot.task.review !== undefined &&
            bot.task.autoMerge === undefined
        );
      for (const bot of reviewed) {
        // biome-ignore lint/performance/noAwaitInLoops: merges land one at a time so each sees the last.
        await apply(bot);
      }
    },

    /** The regular sweep: checks that came back, and work a restart left partway through. */
    async watch(project: Project) {
      const waiting = store.bots
        .all()
        .filter(
          (bot): bot is TaskBot =>
            bot.projectId === project.id &&
            bot.task?.autoMerge !== undefined &&
            !inFlight.has(bot.id)
        );
      for (const bot of waiting) {
        if (bot.task.autoMerge === "merging") {
          // biome-ignore lint/performance/noAwaitInLoops: merges land one at a time so each sees the last.
          await mergeNow(bot);
        } else if (project.remote) {
          await watchOne(project, bot);
        } else {
          void runLocalChecks(bot);
        }
      }
    },
  };
}
