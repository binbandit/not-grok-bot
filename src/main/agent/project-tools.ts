import type { ToolSet } from "ai";
import { tool } from "ai";
import { z } from "zod";
import { createChiefTools } from "@/agent/chief-tools";
import type { Run } from "@/agent/tools";
import type { BranchUpdate } from "@/git";
import { openPullRequest } from "@/git";
import { isTaskBot } from "@/projects";
import type { Services } from "@/services";
import { directConversationId } from "@/store";

// Tools for repo work. A chief plans, queues and reviews task bots' work (see
// chief-tools.ts); a task bot ships its branch as a pull request and reports
// back to its chief.

/** What a chief is asked to do when a task bot reports. */
const NEXT_STEP = {
  done: "Review its work with review_task_bot, then approve_task_bot with a risk, or request_changes.",
  blocked:
    "Unblock it yourself if you can (message_bot). If only the human can decide, flag_for_human.",
  update: "Nothing to do unless it needs something from you.",
} as const;

export function createProjectTools(services: Services, run: Run): ToolSet {
  const { store, chat, projects, approvals } = services;
  const { bot, conversationId, signal } = run;
  const project = bot.projectId ? store.projects.get(bot.projectId) : undefined;
  if (!project) {
    return {};
  }

  if (project.chiefBotId === bot.id) {
    return createChiefTools(services, run, project);
  }

  if (!isTaskBot(bot)) {
    return {};
  }
  const chiefConversation = directConversationId(bot.task.chiefId);
  const tellChief = (text: string, detail?: string) =>
    chat.post({
      kind: "event",
      conversationId: chiefConversation,
      botId: bot.id,
      icon: "git",
      text,
      detail,
      targetBotId: bot.id,
    });

  const base = project.baseBranch;
  /** What update_branch tells the bot. The chat gets a line whenever the branch changed. */
  const describeUpdate = (update: BranchUpdate) => {
    if (update.kind === "current") {
      return `Your branch already has everything on ${base}. Nothing to update.`;
    }
    const commits = `${update.commits} new commit${update.commits === 1 ? "" : "s"}`;
    const conflicted =
      update.kind === "conflicts" ? update.files.join(", ") : "";
    chat.post({
      kind: "event",
      conversationId,
      botId: bot.id,
      icon: "git",
      text: conflicted
        ? `Updating its branch with ${base} hit conflicts`
        : `Updated its branch with ${base}`,
      detail: conflicted || `Merged ${commits} from ${update.from}`,
    });
    // An open pull request only sees the update once it's pushed.
    const push = bot.task.prUrl
      ? ` Then git push origin ${bot.task.branch}, so the pull request picks it up.`
      : "";
    if (!conflicted) {
      return `Merged ${commits} from ${update.from} into ${bot.task.branch} and committed the merge. Run the tests again before you report back.${push}`;
    }
    return [
      `Merging ${commits} from ${update.from} into ${bot.task.branch} stopped on conflicts in ${conflicted}. The merge is still in progress.`,
      "To finish it:",
      "1. Read each conflicted file and resolve every <<<<<<< / ======= / >>>>>>> block with edit_file, keeping what both sides meant.",
      "2. git add each resolved file, then git commit --no-edit (run_command, one command at a time).",
      `3. Run the tests again before you report back.${push}`,
      "To back out instead: git merge --abort.",
    ].join("\n");
  };

  const reporting: ToolSet = {
    update_branch: tool({
      description: `Bring your branch up to date by merging the latest ${base} into it${project.remote ? " (fetched from origin)" : ""}. Use it when your chief or the human asks, usually because your branch conflicts with ${base}. Commit your work first.`,
      inputSchema: z.object({}),
      execute: async () => {
        try {
          return describeUpdate(await projects.updateBranch(bot));
        } catch (error) {
          return `Couldn't update: ${error instanceof Error ? error.message : String(error)}`;
        }
      },
    }),

    report_to_chief: tool({
      description:
        "Tell your chief where things stand. Use status done when the work is ready to merge (with or without a pull request), blocked when you need a decision, or update for progress. Your chief reviews your work and decides; you don't message the human.",
      inputSchema: z.object({
        status: z.enum(["done", "blocked", "update"]),
        summary: z
          .string()
          .describe(
            "Plain-language summary: what changed, how you verified it, what's left (or what you need decided)"
          ),
      }),
      execute: async ({ status, summary }) => {
        const chief = store.bots.get(bot.task.chiefId);
        if (!chief) {
          return "Your chief is gone; tell the human instead.";
        }
        run.markReported();
        // "Done" means ready to merge only when there's committed work to merge.
        if (status === "done") {
          await projects.reportDone(bot);
        } else if (status === "blocked") {
          await projects.block(bot, summary);
        }
        chat.post({
          kind: "event",
          conversationId: chiefConversation,
          botId: bot.id,
          icon: "message-in",
          text: `Message from ${bot.name}`,
          targetBotId: bot.id,
        });
        // A report is for the chief: the human hears about it in the digest.
        chat.post(
          {
            kind: "bot",
            conversationId: chiefConversation,
            botId: bot.id,
            text: summary,
          },
          { silent: true }
        );
        chat.post({
          kind: "event",
          conversationId,
          botId: bot.id,
          icon: "message-out",
          text: `Messaged ${chief.name}`,
          detail: summary,
          targetBotId: chief.id,
        });
        run.wake(
          chief.id,
          `[Task bot ${bot.name} reported "${status}" (above). ${NEXT_STEP[status]} The human hears about finished work in your digest, so don't message them about it.]`
        );
        return "Sent to your chief.";
      },
    }),
  };
  if (!project.remote) {
    // Nowhere to push: the human merges the branch locally.
    return reporting;
  }
  // Once the human has handed merging (or everyday git and gh) to the team, opening a pull request is part of the job.
  const opensWithoutAsking =
    (project.mergePolicy ?? "human") !== "human" ||
    (project.commandPolicy ?? "ask") !== "ask";
  return {
    open_pull_request: tool({
      description: `Push your branch and open a pull request into the base branch. Commit your work first.${opensWithoutAsking ? "" : " The human approves this."}`,
      inputSchema: z.object({
        title: z.string(),
        body: z.string().describe("What changed, why, and how you verified it"),
      }),
      execute: async ({ title, body }) => {
        const allowed =
          opensWithoutAsking ||
          (await approvals.request({
            botId: bot.id,
            conversationId,
            signal,
            tool: "open_pull_request",
            title: "open a pull request",
            detail: `${title}\n${bot.task.branch} → ${project.baseBranch}`,
          }));
        if (!allowed) {
          return "The human didn't approve opening the pull request. Ask them what to change.";
        }
        const url = await openPullRequest(
          bot.task.worktreePath,
          bot.task.branch,
          project.baseBranch,
          title,
          body
        );
        projects.setTask(bot, { prUrl: url });
        chat.post({
          kind: "event",
          conversationId,
          botId: bot.id,
          icon: "git",
          text: "Opened a pull request",
          detail: url,
        });
        tellChief(`${bot.name} opened a pull request`, url);
        return `Opened ${url}. Report to your chief with status done; it reviews it from here.`;
      },
    }),

    ...reporting,
  };
}
