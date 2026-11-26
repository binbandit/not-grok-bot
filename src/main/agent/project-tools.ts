import type { ToolSet } from "ai";
import { tool } from "ai";
import { z } from "zod";
import type { Run } from "@/agent/tools";
import { changesSince, openPullRequest } from "@/git";
import { isTaskBot } from "@/projects";
import type { Services } from "@/services";
import { directConversationId } from "@/store";

/** Enough diff for a careful review without swamping the model. */
const REVIEW_DIFF_LIMIT = 24_000;

// Tools for repo work. A chief spawns and tracks task bots; a task bot ships
// its branch as a pull request and reports back to its chief.

export function createProjectTools(services: Services, run: Run): ToolSet {
  const { store, chat, projects, approvals } = services;
  const { bot, conversationId, signal } = run;
  const project = bot.projectId ? store.projects.get(bot.projectId) : undefined;
  if (!project) {
    return {};
  }

  if (project.chiefBotId === bot.id) {
    const findTaskBot = (name: string) =>
      projects
        .taskBotsOf(project.id)
        .find(
          (candidate) =>
            candidate.name.toLowerCase() === name.trim().toLowerCase()
        );

    // Without a remote there's no pull request to merge, so the chief can merge locally.
    const merging: ToolSet = project.remote
      ? {}
      : {
          merge_task_bot: tool({
            description: `Merge a task bot's committed branch into ${project.baseBranch} in the main checkout, then retire it. Review it first. The human approves this.`,
            inputSchema: z.object({ name: z.string() }),
            execute: async ({ name }) => {
              const target = findTaskBot(name);
              if (!target) {
                return `No task bot named "${name}".`;
              }
              const allowed = await approvals.request({
                botId: bot.id,
                conversationId,
                signal,
                tool: "merge_task_bot",
                title: `merge ${target.name}`,
                detail: `${target.task.branch} → ${project.baseBranch}`,
              });
              if (!allowed) {
                return "The human didn't approve the merge.";
              }
              const result = await projects.merge(target);
              return "error" in result
                ? `Couldn't merge: ${result.error}`
                : `Merged ${target.task.branch} into ${project.baseBranch}; ${target.name} retired.`;
            },
          }),
        };

    return {
      ...merging,

      spawn_task_bot: tool({
        description:
          "Start a temporary task bot for one focused change. It gets its own branch and git worktree, does the work, opens a pull request, and reports back. It retires on its own once its work is merged.",
        inputSchema: z.object({
          task: z
            .string()
            .describe(
              "Everything the task bot needs: the goal, constraints, and how to verify it"
            ),
          name: z
            .string()
            .optional()
            .describe("A short kebab-case name, e.g. fix-login-redirect"),
        }),
        execute: async ({ task, name }) => {
          const spawned = await projects.spawn(bot, task, name);
          chat.post({
            kind: "event",
            conversationId,
            botId: bot.id,
            icon: "spawn",
            text: `Spawned ${spawned.name}`,
            detail: task,
            targetBotId: spawned.id,
          });
          run.wake(
            spawned.id,
            `[${bot.name} assigned you this task. Start now.]\n${task}`
          );
          return `Spawned ${spawned.name} on branch ${spawned.task.branch}. It will report back to you.`;
        },
      }),

      list_task_bots: tool({
        description:
          "See the task bots working on this repo and where each one is.",
        inputSchema: z.object({}),
        execute: () => {
          const bots = projects.taskBotsOf(project.id);
          if (bots.length === 0) {
            return "No task bots right now.";
          }
          return bots
            .map(({ name, task }) =>
              [
                `- ${name} (${task.status === "review" ? "waiting to be merged" : "working"})`,
                `  branch ${task.branch}`,
                task.prUrl ? `  PR ${task.prUrl}` : "",
                `  task: ${task.description.slice(0, 160)}`,
              ]
                .filter(Boolean)
                .join("\n")
            )
            .join("\n");
        },
      }),

      review_task_bot: tool({
        description:
          "Read a task bot's work so far: its commits and the full diff of what it changed, including uncommitted edits. Review before telling the human it's ready.",
        inputSchema: z.object({ name: z.string() }),
        execute: async ({ name }) => {
          const target = findTaskBot(name);
          if (!target) {
            return `No task bot named "${name}".`;
          }
          const changes = await changesSince(
            target.task.worktreePath,
            target.task.startCommit
          );
          const commits =
            changes.commits
              .map((commit) => `${commit.hash} ${commit.subject}`)
              .join("\n") || "(none yet)";
          const files =
            changes.files
              .map((file) => `${file.path} (+${file.added} -${file.removed})`)
              .join("\n") || "(none)";
          const untracked =
            changes.untracked.length > 0
              ? `\nNew, uncommitted files: ${changes.untracked.join(", ")}`
              : "";
          const diff =
            changes.patch.length > REVIEW_DIFF_LIMIT
              ? `${changes.patch.slice(0, REVIEW_DIFF_LIMIT)}\n…(diff cut short)`
              : changes.patch;
          return `Branch ${target.task.branch}\nCommits:\n${commits}\nFiles:\n${files}${untracked}\n\n${diff || "(no diff)"}`;
        },
      }),

      discard_task_bot: tool({
        description:
          "Stop a task bot and delete its branch and worktree, throwing its unmerged work away. The human approves this.",
        inputSchema: z.object({ name: z.string(), reason: z.string() }),
        execute: async ({ name, reason }) => {
          const target = findTaskBot(name);
          if (!target) {
            return `No task bot named "${name}".`;
          }
          const allowed = await approvals.request({
            botId: bot.id,
            conversationId,
            signal,
            tool: "discard_task_bot",
            title: `discard ${target.name}`,
            detail: `${reason}\nBranch ${target.task.branch} and its unmerged work will be deleted.`,
          });
          if (!allowed) {
            return "The human kept it.";
          }
          await projects.retire(target, "discarded");
          return `${target.name} was discarded.`;
        },
      }),
    };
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

  const reporting: ToolSet = {
    report_to_chief: tool({
      description:
        "Tell your chief where things stand. Use status done when the work is ready to merge (with or without a pull request), blocked when you need a decision, or update for progress.",
      inputSchema: z.object({
        status: z.enum(["done", "blocked", "update"]),
        summary: z
          .string()
          .describe(
            "Plain-language summary: what changed, how you verified it, what's left"
          ),
      }),
      execute: async ({ status, summary }) => {
        const chief = store.bots.get(bot.task.chiefId);
        if (!chief) {
          return "Your chief is gone; tell the human instead.";
        }
        run.markReported();
        // "Done" means ready to merge only when there's committed work to merge.
        if (
          status === "done" &&
          bot.task.status === "working" &&
          (await projects.noteWork(bot))
        ) {
          projects.setTask(bot, { status: "review" });
        }
        chat.post({
          kind: "event",
          conversationId: chiefConversation,
          botId: bot.id,
          icon: "message-in",
          text: `Message from ${bot.name}`,
          targetBotId: bot.id,
        });
        chat.post({
          kind: "bot",
          conversationId: chiefConversation,
          botId: bot.id,
          text: summary,
        });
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
          `[Task bot ${bot.name} reported "${status}" (above). Decide what's next. If the work needs the human's review, a merge, or a decision, tell them plainly.]`
        );
        return "Sent to your chief.";
      },
    }),
  };
  if (!project.remote) {
    // Nowhere to push: the human merges the branch locally.
    return reporting;
  }
  return {
    open_pull_request: tool({
      description:
        "Push your branch and open a pull request into the base branch. Commit your work first. The human approves this.",
      inputSchema: z.object({
        title: z.string(),
        body: z.string().describe("What changed, why, and how you verified it"),
      }),
      execute: async ({ title, body }) => {
        const allowed = await approvals.request({
          botId: bot.id,
          conversationId,
          signal,
          tool: "open_pull_request",
          title: "open a pull request",
          detail: `${title}\n${bot.task.branch} → ${project.baseBranch}`,
        });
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
        projects.setTask(bot, { status: "review", prUrl: url });
        chat.post({
          kind: "event",
          conversationId,
          botId: bot.id,
          icon: "git",
          text: "Opened a pull request",
          detail: url,
        });
        tellChief(`${bot.name} opened a pull request`, url);
        return `Opened ${url}. Report to your chief, then wait for review.`;
      },
    }),

    ...reporting,
  };
}
