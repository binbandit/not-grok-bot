import { checksRunUnasked } from "@/agent/approvals";
import type { Terminal } from "@/computer/terminal";
import {
  branchTip,
  isolatedCheckout,
  mergePullRequest,
  pullRequestChecks,
  pullRequestMergeability,
  pullRequestState,
  removeCheckout,
} from "@/git";
import type { TaskBot } from "@/projects";
import type { ChecksState, MergeDecision } from "@/shared/policy";
import { autoMergeDecision, mergeDecision } from "@/shared/policy";
import type { BotTask, Project, RepoCommands, Risk } from "@/shared/types";
import type { Store } from "@/store";

// The chief reviews each task bot's work and approves one exact commit with a
// risk. What happens next is the project's merge policy: wait for the human,
// merge once that commit's checks pass, or merge straight away. High-risk work
// always waits. Right before any merge the app decides again from the latest
// policy, verdict and head, so a tightened policy or a newer push stops it.
// Every merge the app makes is recorded in the chief's chat, and none notifies.

/** The checks a repo without CI runs before an auto-merge, cheapest first. */
const LOCAL_CHECKS: (keyof RepoCommands)[] = ["typecheck", "lint", "test"];
const CHECK_TIMEOUT_MS = 15 * 60_000;
const OUTPUT_TAIL = 3000;

/** The start of a commit hash, enough to tell two apart in a note. */
export const shortSha = (sha: string) => sha.slice(0, 7);

type MergeResult = { ok: true } | { error: string; conflicts?: string[] };

type Context = {
  store: Store;
  terminal: Terminal;
  wake: (botId: string, trigger: string) => void;
  projectOf: (bot: TaskBot) => Project | undefined;
  setTask: (botId: string, patch: Partial<BotTask>) => void;
  /** Back to work on `trigger` as soon as the project has a free slot. */
  sendBackToWork: (botId: string, trigger: string) => void;
  /** Merges exactly `commit` into the base branch locally, then retires the bot unless more of its work is left. */
  merge: (bot: TaskBot, commit: string) => Promise<MergeResult>;
  /** Retires a task bot whose work landed at `merged`, unless more of its own is left. */
  retireMerged: (bot: TaskBot, merged: string) => Promise<unknown>;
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
  /** Task bots the app is deciding on, checking or merging, so overlapping calls leave them be. */
  const inFlight = new Set<string>();
  /** Local merges into a project's main checkout, one at a time. */
  const merging = new Map<string, Promise<unknown>>();

  const latest = (botId: string) => {
    const bot = store.bots.get(botId);
    return bot?.task && bot.projectId ? (bot as TaskBot) : undefined;
  };
  /** The latest copies of armed work and its project, or null once it's no longer set to merge. */
  const armed = (botId: string) => {
    const bot = latest(botId);
    const project = bot && context.projectOf(bot);
    return bot?.task.autoMerge && project ? { bot, project } : null;
  };
  const human = () => store.settings().userName || "The human";
  const viaPullRequest = (project: Project, bot: TaskBot) =>
    Boolean(project.remote && bot.task.prUrl);

  /** One local merge at a time per project: two at once would trip over the same checkout. */
  function serially<T>(projectId: string, work: () => Promise<T>) {
    const next = (merging.get(projectId) ?? Promise.resolve()).then(work, work);
    merging.set(projectId, next);
    return next;
  }

  /** Hands approved work back to its task bot, which reports again when it's fixed. */
  function sendBack(bot: TaskBot, project: Project, why: string, ask: string) {
    context.noteForChief(project, {
      icon: "git",
      text: `Sent ${bot.name} back: ${why.split("\n")[0]}`,
    });
    const push = project.remote ? `, git push origin ${bot.task.branch}` : "";
    context.sendBackToWork(
      bot.id,
      `[Your work was approved, but ${why}. ${ask} Then run the tests again, commit${push}, and report_to_chief with status done.]`
    );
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

  /** The branch moved on from the approved commit: what's there now was never reviewed, so the chief looks again. */
  function changedSinceApproval(
    bot: TaskBot,
    project: Project,
    head: string | null
  ) {
    const approved = bot.task.review?.sha;
    context.setTask(bot.id, {
      review: undefined,
      autoMerge: undefined,
      settledAt: Date.now(),
    });
    context.noteForChief(project, {
      icon: "git",
      text: `${bot.name} changed after it was approved, so it wasn't merged`,
      detail:
        approved && head
          ? `Approved ${shortSha(approved)}, now at ${shortSha(head)}`
          : undefined,
    });
    context.wake(
      project.chiefBotId,
      `[${bot.name}'s work changed after you approved it, so it wasn't merged: what's there now hasn't been reviewed. Review it again with review_task_bot, then approve_task_bot or request_changes.]`
    );
    return `${bot.name} changed after it was approved, so it wasn't merged. It needs a fresh review.`;
  }

  /** Why approved work waits for the human, for the chief to pass on. */
  function holdReason(reason: "policy" | "risk", risk: Risk) {
    if (reason === "policy") {
      return `${human()} merges each task here, so it goes in the next digest.`;
    }
    return risk === "high"
      ? `it's high risk, so it waits for ${human()}. They've been told.`
      : `this repo only auto-merges low-risk work, so it waits for ${human()} and goes in the next digest.`;
  }

  /** The policy no longer allows merging armed work by itself: it stands down and waits for the human. */
  function standDown(
    bot: TaskBot,
    project: Project,
    reason: "policy" | "risk",
    risk: Risk
  ) {
    context.setTask(bot.id, { autoMerge: undefined });
    const why = holdReason(reason, risk);
    context.noteForChief(project, {
      icon: "git",
      text: `${bot.name} won't auto-merge after all`,
      detail: `The policy changed: ${why}`,
    });
    return `${bot.name} won't auto-merge after all: ${why}`;
  }

  /**
   * For a repo without CI, "checks pass" means its own typecheck, lint and
   * tests pass on an isolated checkout of exactly the approved commit, so
   * nothing its bot does meanwhile can change what was checked. If that
   * commit changed the build setup, they aren't the human's checks any more,
   * so they don't run and the work waits for the human.
   */
  async function runLocalChecks(
    bot: TaskBot,
    project: Project,
    sha: string
  ): Promise<{
    checks: ChecksState | "setup changed";
    failed?: { command: string; output: string };
  }> {
    const commands = LOCAL_CHECKS.flatMap(
      (check) => project.commands?.[check] ?? []
    );
    if (commands.length === 0) {
      return { checks: "pass" };
    }
    const path = `${bot.task.worktreePath}.checks`;
    try {
      await isolatedCheckout(
        project.repoPath,
        bot.task.worktreePath,
        sha,
        path
      );
      if (!(await checksRunUnasked(store, bot, project, commands, path))) {
        return { checks: "setup changed" };
      }
      for (const command of commands) {
        // biome-ignore lint/performance/noAwaitInLoops: checks run one after another, like CI steps.
        const result = await context.terminal.run(bot.id, command, {
          cwd: path,
          timeoutMs: CHECK_TIMEOUT_MS,
        });
        if (result.exitCode !== 0) {
          return {
            checks: "fail",
            failed: { command, output: result.output.slice(-OUTPUT_TAIL) },
          };
        }
      }
      return { checks: "pass" };
    } finally {
      await removeCheckout(project.repoPath, path);
    }
  }

  /** Where the work is now: its pull request's head (with checks for the approved commit), or its branch here. */
  async function lookAt(bot: TaskBot, project: Project, sha: string) {
    if (viaPullRequest(project, bot)) {
      return pullRequestChecks(
        project.repoPath,
        bot.task.prUrl ?? "",
        sha,
        bot.task.review?.at
      );
    }
    const head = await branchTip(project.repoPath, bot.task.branch);
    return head ? { head, checks: null } : null;
  }

  /**
   * GitHub didn't take the merge. Works out why: it went in after all, a push
   * since, conflicts, a base it must catch up with, or GitHub not having
   * worked out yet whether it can merge (it does that lazily, and asking
   * starts it). That last one stays armed for the next sweep, since it's no
   * answer; anything else unexpected waits for the human.
   */
  async function afterRefusedMerge(
    bot: TaskBot,
    project: Project,
    url: string,
    sha: string,
    error: unknown
  ): Promise<string> {
    const state = await pullRequestState(project.repoPath, url);
    if (state?.state === "MERGED" && state.head) {
      // It went in after all (a merge an earlier session started, say).
      await context.retireMerged(bot, state.head);
      return `${bot.name}'s pull request is merged.`;
    }
    if (state?.head && state.head !== sha) {
      return changedSinceApproval(bot, project, state.head);
    }
    const mergeability = await pullRequestMergeability(project.repoPath, url);
    if (mergeability === "unknown") {
      return `GitHub is still working out whether ${bot.name}'s pull request can merge. It's tried again shortly.`;
    }
    if (mergeability === "other") {
      return leaveForHuman(
        bot,
        project,
        error instanceof Error ? error.message : String(error)
      );
    }
    const why =
      mergeability === "conflicts"
        ? `its pull request conflicts with ${project.baseBranch}`
        : `its pull request is behind ${project.baseBranch}, which this repo requires to be up to date`;
    sendBack(
      bot,
      project,
      why,
      mergeability === "conflicts"
        ? "Run update_branch and resolve the conflicts."
        : "Run update_branch."
    );
    return `${bot.name} wasn't merged: ${why}. It's updating its branch and will report back.`;
  }

  /** Merges exactly the approved commit: the pull request on GitHub only while it's still its head, or that commit locally. */
  async function dispatch(
    bot: TaskBot,
    project: Project,
    sha: string
  ): Promise<string> {
    context.setTask(bot.id, { autoMerge: "merging" });
    const url = bot.task.prUrl;
    if (viaPullRequest(project, bot) && url) {
      try {
        const method = await mergePullRequest(project.repoPath, url, sha);
        await context.retireMerged(bot, sha);
        return `Merged ${bot.name}'s pull request (${method}).`;
      } catch (error) {
        return afterRefusedMerge(bot, project, url, sha, error);
      }
    }
    const result = await serially(project.id, () => context.merge(bot, sha));
    if (!("error" in result)) {
      return `Merged ${bot.task.branch} at ${shortSha(sha)} into ${project.baseBranch}.`;
    }
    if (result.conflicts) {
      sendBack(
        bot,
        project,
        `its branch conflicts with ${project.baseBranch} in ${result.conflicts.join(", ")}`,
        "Run update_branch and resolve the conflicts."
      );
      return `${bot.name}'s branch conflicts with ${project.baseBranch}, so it wasn't merged. It's updating its branch and will report back.`;
    }
    return leaveForHuman(bot, project, result.error);
  }

  /** Acts on a decision made from the latest copies. */
  function act(
    bot: TaskBot,
    project: Project,
    decision: MergeDecision,
    look: { head: string; failed?: { command: string; output: string } }
  ): Promise<string> | string {
    const sha = bot.task.review?.sha ?? "";
    if (decision.action === "merge") {
      return dispatch(bot, project, sha);
    }
    if (decision.action === "check") {
      context.setTask(bot.id, { autoMerge: "checks" });
      return `Approved. ${bot.name} merges once its checks pass.`;
    }
    switch (decision.reason) {
      case "changed":
        return changedSinceApproval(bot, project, look.head);
      case "policy":
      case "risk":
        return standDown(
          bot,
          project,
          decision.reason,
          bot.task.review?.risk ?? "high"
        );
      case "checks": {
        const why = look.failed
          ? `\`${look.failed.command}\` failed before it could merge:\n${look.failed.output.trim()}\n`
          : "its pull request's checks failed";
        sendBack(
          bot,
          project,
          why,
          look.failed ? "Fix it." : "See which with gh pr checks, and fix them."
        );
        return `${bot.name}'s checks failed, so it's fixing them.`;
      }
      default:
        context.setTask(bot.id, { autoMerge: undefined });
        return `${bot.name} hasn't been approved.`;
    }
  }

  /**
   * Moves armed work along: looks at where it is now, runs or reads its checks,
   * and merges, waits or stands down. Every step decides again from the latest
   * copies, since a policy, a verdict or the branch can change during any await.
   */
  async function advance(botId: string): Promise<string> {
    const bot = latest(botId);
    const project = bot && context.projectOf(bot);
    if (!(bot && project)) {
      return "That task bot is gone.";
    }
    if (inFlight.has(botId)) {
      return `${bot.name} is already being merged.`;
    }
    inFlight.add(botId);
    try {
      const sha = bot.task.review?.sha;
      if (!(bot.task.autoMerge && sha)) {
        return `${bot.name} hasn't been approved.`;
      }
      const look = await lookAt(bot, project, sha);
      if (!look) {
        // gh or git couldn't say: nothing changes, and the regular sweep looks again.
        return `Couldn't check on ${bot.name} right now; it's tried again shortly.`;
      }
      let now = armed(botId);
      if (!now) {
        return `${bot.name} isn't set to merge any more.`;
      }
      let decision = autoMergeDecision(
        now.project,
        now.bot.task,
        look.head,
        look.checks
      );
      let failed: { command: string; output: string } | undefined;
      if (
        decision.action === "check" &&
        !viaPullRequest(now.project, now.bot)
      ) {
        context.setTask(botId, { autoMerge: "checks" });
        const local = await runLocalChecks(now.bot, now.project, sha);
        if (local.checks === "setup changed") {
          return leaveForHuman(
            now.bot,
            now.project,
            "Its changes touch the build setup (scripts, build files or toolchain pins), so the app didn't run its checks."
          );
        }
        ({ failed } = local);
        // The checks took a while: decide again from the latest copies and the branch as it is now.
        const head = await branchTip(now.project.repoPath, now.bot.task.branch);
        now = armed(botId);
        if (!now) {
          return `${bot.name} isn't set to merge any more.`;
        }
        decision = autoMergeDecision(
          now.project,
          now.bot.task,
          head,
          local.checks
        );
      }
      return await act(now.bot, now.project, decision, {
        head: look.head,
        failed,
      });
    } finally {
      inFlight.delete(botId);
      context.settled(project.id);
    }
  }

  /**
   * Puts the policy as it is now to work on approved work: arms it to merge
   * (once its checks pass, or straight away), or, when the policy no longer
   * lets it merge alone, stands armed work down. Returns what happens, for the chief.
   */
  function arm(bot: TaskBot): Promise<string> | string {
    const project = context.projectOf(bot);
    const { review } = bot.task;
    if (!(project && review)) {
      return `${bot.name} hasn't been reviewed.`;
    }
    const decision = mergeDecision(project, review.risk, null);
    if (decision.action === "hold") {
      // An auto-merge already under way decides again before it merges.
      if (bot.task.autoMerge && !inFlight.has(bot.id)) {
        return standDown(
          bot,
          project,
          decision.reason === "risk" ? "risk" : "policy",
          review.risk
        );
      }
      const why = holdReason(
        decision.reason === "risk" ? "risk" : "policy",
        review.risk
      );
      return review.risk === "high"
        ? `Approved, but ${why}`
        : `Approved. ${why.charAt(0).toUpperCase()}${why.slice(1)}`;
    }
    const marker = decision.action === "merge" ? "merging" : "checks";
    if (bot.task.autoMerge === marker) {
      return `${bot.name} is already set to merge.`;
    }
    context.setTask(bot.id, { autoMerge: marker });
    if (marker === "checks") {
      void advance(bot.id);
      return `Approved. ${bot.name} merges once its checks pass.`;
    }
    return advance(bot.id);
  }

  return {
    /**
     * The chief's verdict on the commit it reviewed. It only stands for that
     * commit: approving needs a review of the work as it is now. High-risk work
     * interrupts the human right away; everything else goes by the policy and
     * the digest.
     */
    async approve(bot: TaskBot, risk: Risk, reason: string): Promise<string> {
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
      const { reviewed } = bot.task;
      if (!reviewed) {
        return `Review ${bot.name}'s work with review_task_bot first, then approve it.`;
      }
      const where = viaPullRequest(project, bot) ? "pull request" : "branch";
      const head = viaPullRequest(project, bot)
        ? (await pullRequestState(project.repoPath, bot.task.prUrl ?? ""))?.head
        : await branchTip(project.repoPath, bot.task.branch);
      if (!head) {
        return `Couldn't tell where ${bot.name}'s ${where} is right now. Try again in a moment.`;
      }
      if (head !== reviewed.sha) {
        return `${bot.name}'s ${where} is at ${shortSha(head)}, but you reviewed ${shortSha(reviewed.sha)}. ${where === "pull request" ? "Have it git push what you reviewed, or review what's there now" : "Review it again"}, then approve.`;
      }
      const review = { risk, reason, at: Date.now(), sha: head };
      context.setTask(bot.id, { review });
      context.noteForChief(project, {
        icon: "git",
        text: `Approved ${bot.name} · ${risk} risk`,
        detail: `${reason}\nAt ${shortSha(head)}`,
      });
      if (risk === "high") {
        context.chiefSays(
          project,
          `${bot.name} needs your review: it's high risk. ${reason}${bot.task.prUrl ? `\n${bot.task.prUrl}` : "\nMerge it from its details, or tell me to."}`
        );
      }
      const approved = latest(bot.id);
      return approved ? arm(approved) : "That task bot is gone.";
    },

    /**
     * After a policy change: approved work the new policy allows is armed, and
     * armed work it no longer allows stands down.
     */
    async reapply(project: Project) {
      const reviewed = store.bots
        .all()
        .filter(
          (bot): bot is TaskBot =>
            bot.projectId === project.id &&
            bot.task?.status === "review" &&
            bot.task.review !== undefined
        );
      for (const bot of reviewed) {
        // biome-ignore lint/performance/noAwaitInLoops: merges land one at a time so each sees the last.
        await arm(bot);
      }
    },

    /**
     * The regular sweep, and the first one after a restart: armed work is
     * looked at again (checks that came back, a merge an earlier session left
     * partway), always under the policy as it is now. Local checks can take
     * minutes, so the sweep doesn't wait for them.
     */
    watch(project: Project) {
      for (const bot of store.bots.all()) {
        if (
          bot.projectId === project.id &&
          bot.task?.autoMerge !== undefined &&
          !inFlight.has(bot.id)
        ) {
          void advance(bot.id);
        }
      }
    },
  };
}
