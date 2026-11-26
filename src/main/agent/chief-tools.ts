import type { ToolSet } from "ai";
import { tool } from "ai";
import { z } from "zod";
import type { Run } from "@/agent/tools";
import { shortSha } from "@/auto-merge";
import { describeBacklogItem, parseBacklog } from "@/backlog";
import {
  branchTip,
  changesSince,
  pullRequestState,
  uncommittedFiles,
} from "@/git";
import type { TaskDraft } from "@/projects";
import type { Services } from "@/services";
import type { ProjectPolicy } from "@/shared/policy";
import {
  COMMAND_POLICY_LABELS,
  isActive,
  loosens,
  MAX_TASK_BOTS,
  MERGE_POLICY_LABELS,
  maxTaskBotsOf,
  stageLabel,
  taskTitle,
} from "@/shared/policy";
import type { Project } from "@/shared/types";
import { COMMAND_POLICIES, MERGE_POLICIES, RISKS } from "@/shared/types";
import { directConversationId } from "@/store";
import { findQueued } from "@/task-queue";

/** Enough diff for a careful review without swamping the model. */
const REVIEW_DIFF_LIMIT = 24_000;
/** A pasted backlog this long is almost certainly a mistake. */
const MAX_BATCH = 200;

// A chief's tools: take on work (one task or a whole backlog), review what
// task bots finish and give it a risk, and run the repo the way the human set
// it up. The app does the rest: slots, queue, merges and digests.

export function createChiefTools(
  services: Services,
  run: Run,
  project: Project
): ToolSet {
  const { store, chat, projects, approvals } = services;
  const { bot, conversationId, signal } = run;
  const human = store.settings().userName || "the human";

  const findTaskBot = (name: string) =>
    projects
      .taskBotsOf(project.id)
      .find(
        (candidate) =>
          candidate.name.toLowerCase() === name.trim().toLowerCase()
      );
  const noSuchBot = (name: string) => {
    const names = projects.taskBotsOf(project.id).map(({ name: n }) => n);
    return `No task bot named "${name}".${names.length > 0 ? ` Task bots: ${names.join(", ")}.` : ""}`;
  };
  const note = (text: string, detail?: string, targetBotId?: string) =>
    chat.post({
      kind: "event",
      conversationId,
      botId: bot.id,
      icon: "git",
      text,
      ...(detail ? { detail } : {}),
      ...(targetBotId ? { targetBotId } : {}),
    });

  /** How taking on tasks went, in a line the chief can pass on. */
  const describeIntake = async (drafts: TaskDraft[]) => {
    const { started, waiting, ahead } = await projects.enqueue(bot, drafts);
    const limit = maxTaskBotsOf(store.projects.get(project.id) ?? project);
    const parts = [
      started.length > 0
        ? `Started ${started.map(({ name, task }) => `${name} (${task.branch})`).join(", ")}.`
        : "",
      waiting.length > 0
        ? `${waiting.length} queued${ahead > 0 ? ` behind ${ahead} others` : ""}; they start as task bots finish (${limit} at once).`
        : "",
    ];
    return `${parts.filter(Boolean).join(" ")} They report back to you.`;
  };

  // Without a remote there's no pull request to merge, so the chief can merge locally.
  const merging: ToolSet = project.remote
    ? {}
    : {
        merge_task_bot: tool({
          description: `Merge a task bot's committed branch into ${project.baseBranch} in the main checkout, then retire it, when ${human} asks you to. Review it first. The human approves this.`,
          inputSchema: z.object({ name: z.string() }),
          execute: async ({ name }) => {
            const target = findTaskBot(name);
            if (!target) {
              return noSuchBot(name);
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
            if (!("error" in result)) {
              return `Merged ${target.task.branch} into ${project.baseBranch}; ${target.name} retired.`;
            }
            return result.conflicts
              ? `Couldn't merge: ${result.error} Ask ${target.name} with request_changes to run update_branch and resolve the conflicts, then merge again once it has.`
              : `Couldn't merge: ${result.error}`;
          },
        }),
      };

  return {
    ...merging,

    spawn_task_bot: tool({
      description:
        "Take on one focused change. A task bot gets its own branch and git worktree, does the work, opens a pull request, and reports back; it retires once its work is merged. If the project already has as many task bots working as it allows, the task waits in the queue and starts as one finishes.",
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
      execute: ({ task, name }) =>
        describeIntake([
          {
            title: taskTitle({ description: task }),
            description: task,
            ...(name ? { name } : {}),
          },
        ]),
    }),

    queue_tasks: tool({
      description: `Take on many tasks at once, each for its own task bot: a list ${human} pasted, "gh issue list" output (or its --json), issue links, or your own list, one task per line. The app runs a few at a time and starts the rest as task bots finish. Lines indented under an item add detail to it.`,
      inputSchema: z.object({
        list: z
          .string()
          .describe(
            "The tasks, one per line or list item, exactly as given (no need to rewrite them)"
          ),
        context: z
          .string()
          .optional()
          .describe(
            "What every one of these task bots should know: shared constraints, where to look, how to verify"
          ),
      }),
      execute: ({ list, context }) => {
        const items = parseBacklog(list);
        if (items.length === 0) {
          return "No tasks found in that list. Put one task per line.";
        }
        if (items.length > MAX_BATCH) {
          return `That's ${items.length} tasks; take on at most ${MAX_BATCH} at once.`;
        }
        return describeIntake(
          items.map((item) => ({
            title: item.title,
            description: describeBacklogItem(item, context),
            ...(item.issue
              ? {
                  name: `${item.title.split(" ").slice(0, 3).join(" ")} ${item.issue}`,
                }
              : {}),
          }))
        );
      },
    }),

    drop_queued_task: tool({
      description:
        "Take a task out of the queue before a task bot starts on it.",
      inputSchema: z.object({
        title: z.string().describe("Its title, or enough of it to tell"),
      }),
      execute: ({ title }) => {
        const queue = store.projects.get(project.id)?.queue ?? [];
        const found = findQueued(queue, title);
        if (!found) {
          return `Nothing queued matches "${title}".`;
        }
        projects.unqueue(project.id, found.id);
        note(`Dropped "${found.title}" from the queue`);
        return `Dropped "${found.title}".`;
      },
    }),

    list_task_bots: tool({
      description:
        "See the task bots working on this repo, where each one stands, and what's queued.",
      inputSchema: z.object({}),
      execute: () => {
        const latest = store.projects.get(project.id) ?? project;
        const bots = projects.taskBotsOf(project.id);
        const queue = latest.queue ?? [];
        if (bots.length === 0 && queue.length === 0) {
          return "No task bots and nothing queued.";
        }
        const working = bots.filter(({ task }) => isActive(task)).length;
        const lines = bots.map(({ name, task }) =>
          [
            `- ${name}: ${stageLabel(task, latest)}${task.review ? ` · ${task.review.risk} risk (${task.review.reason})` : ""}`,
            `  branch ${task.branch}${task.behind ? `, ${task.behind} commit${task.behind === 1 ? "" : "s"} behind ${latest.baseBranch}` : ""}`,
            task.prUrl ? `  PR ${task.prUrl}` : "",
            task.blocker ? `  blocked on: ${task.blocker.slice(0, 200)}` : "",
            `  task: ${taskTitle(task)}`,
          ]
            .filter(Boolean)
            .join("\n")
        );
        const queued =
          queue.length > 0
            ? [
                `Queued (${queue.length}), in order:`,
                ...queue.map(
                  (task, i) =>
                    `${i + 1}. ${task.title}${task.failed ? ` (couldn't start: ${task.failed.error.slice(0, 200)}; it's tried again shortly)` : ""}`
                ),
              ]
            : [];
        return [
          `${working} of ${maxTaskBotsOf(latest)} working at once.`,
          ...lines,
          ...queued,
        ].join("\n");
      },
    }),

    review_task_bot: tool({
      description:
        "Read a task bot's work: its commits and the full diff of exactly what it committed, which is what approve_task_bot approves. A big diff comes in parts. Review before you approve it or request changes, and again after it changes.",
      inputSchema: z.object({
        name: z.string(),
        part: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Which part of a long diff to read, from 1"),
      }),
      execute: async ({ name, part = 1 }) => {
        const target = findTaskBot(name);
        if (!target) {
          return noSuchBot(name);
        }
        const tip = await branchTip(project.repoPath, target.task.branch);
        if (!tip) {
          return `${target.name}'s branch ${target.task.branch} is gone.`;
        }
        const [changes, uncommitted, pullRequest] = await Promise.all([
          changesSince(
            target.task.worktreePath,
            await projects.diffBase(target),
            tip
          ),
          uncommittedFiles(target.task.worktreePath),
          target.task.prUrl
            ? pullRequestState(project.repoPath, target.task.prUrl)
            : Promise.resolve(null),
        ]);
        // What approve_task_bot holds the approval to.
        projects.setTask(target, { reviewed: { sha: tip, at: Date.now() } });
        const commits =
          changes.commits
            .map((commit) => `${commit.hash} ${commit.subject}`)
            .join("\n") || "(none yet)";
        const files =
          changes.files
            .map((file) => `${file.path} (+${file.added} -${file.removed})`)
            .join("\n") || "(none)";
        const notes = [
          uncommitted.length > 0
            ? `Not committed, so not part of this review or any merge: ${uncommitted.join(", ")}`
            : "",
          pullRequest?.head && pullRequest.head !== tip
            ? `Its pull request is at ${shortSha(pullRequest.head)}, not ${shortSha(tip)}: what's on GitHub isn't what you just read. Ask it to git push, then review again before you approve.`
            : "",
          changes.truncated
            ? "The diff is too big to show in full; read the rest of it in the bot's worktree."
            : "",
        ].filter(Boolean);
        const parts = Math.max(
          1,
          Math.ceil(changes.patch.length / REVIEW_DIFF_LIMIT)
        );
        if (part > parts) {
          return `The diff only has ${parts} part${parts === 1 ? "" : "s"}.`;
        }
        const diff = changes.patch.slice(
          (part - 1) * REVIEW_DIFF_LIMIT,
          part * REVIEW_DIFF_LIMIT
        );
        const more =
          part < parts
            ? `\n…(part ${part} of ${parts}: review_task_bot with part ${part + 1} for the rest)`
            : "";
        return [
          `Branch ${target.task.branch} at ${shortSha(tip)}`,
          `Commits:\n${commits}`,
          `Files:\n${files}`,
          ...notes,
          `\n${diff || "(no diff)"}${more}`,
        ].join("\n");
      },
    }),

    approve_task_bot: tool({
      description:
        "Approve a task bot's finished work, with how risky it is, after reading it with review_task_bot. The approval covers exactly the commit you reviewed; if the bot pushes again, it needs a new review. The project's merge policy decides what happens: it waits for the human, merges once checks pass, or merges now. High risk always waits for the human, who's told right away.",
      inputSchema: z.object({
        name: z.string(),
        risk: z
          .enum(RISKS)
          .describe(
            "low: docs, tests, small contained fixes. medium: ordinary features and behavior changes. high: auth, payments, security, data or migrations, deleting things, wide refactors, anything hard to undo"
          ),
        reason: z
          .string()
          .describe('One line on why, e.g. "Only touches the docs"'),
      }),
      execute: ({ name, risk, reason }) => {
        const target = findTaskBot(name);
        return target
          ? projects.approve(target, risk, reason)
          : noSuchBot(name);
      },
    }),

    request_changes: tool({
      description:
        "Send a task bot's work back with what to fix (a bug, a missing test, a conflict to resolve). It works on it and reports back; you don't wait for it.",
      inputSchema: z.object({
        name: z.string(),
        feedback: z
          .string()
          .describe("What to change and why, specific enough to act on"),
      }),
      execute: ({ name, feedback }) => {
        const target = findTaskBot(name);
        if (!target) {
          return noSuchBot(name);
        }
        const taskChat = directConversationId(target.id);
        chat.post({
          kind: "event",
          conversationId: taskChat,
          botId: bot.id,
          icon: "message-in",
          text: `Message from ${bot.name}`,
          targetBotId: bot.id,
        });
        chat.post(
          {
            kind: "bot",
            conversationId: taskChat,
            botId: bot.id,
            text: feedback,
          },
          { silent: true }
        );
        note(`Asked ${target.name} for changes`, feedback, target.id);
        const resumed = projects.sendBackToWork(
          target.id,
          `[${bot.name} reviewed your work and sent it back (above). Make the changes, run the tests again, commit${target.task.prUrl ? `, git push origin ${target.task.branch}` : ""}, then report_to_chief with status done.]`
        );
        return resumed === "waiting"
          ? `Every task bot slot is taken (${maxTaskBotsOf(store.projects.get(project.id) ?? project)} at once), so ${target.name} starts on the changes as soon as one frees up, ahead of new tasks. It reports to you when it's done.`
          : `Sent ${target.name} back to work. It reports to you when it's done.`;
      },
    }),

    discard_task_bot: tool({
      description:
        "Stop a task bot and delete its branch and worktree, throwing its unmerged work away. The human approves this.",
      inputSchema: z.object({ name: z.string(), reason: z.string() }),
      execute: async ({ name, reason }) => {
        const target = findTaskBot(name);
        if (!target) {
          return noSuchBot(name);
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

    set_project_policy: tool({
      description: `Change how ${project.name} runs, when ${human} tells you to. Anything that lets the team do more without them (merging, commands) needs their OK; tightening doesn't.`,
      inputSchema: z.object({
        merge: z
          .enum(MERGE_POLICIES)
          .optional()
          .describe(
            "human: they merge each one. checks: merge once you approve and its checks pass. approved: merge once you approve"
          ),
        low_risk_only: z
          .boolean()
          .optional()
          .describe("Auto-merge only work you rated low risk"),
        max_task_bots: z
          .number()
          .int()
          .min(1)
          .max(MAX_TASK_BOTS)
          .optional()
          .describe("How many task bots work at once"),
        commands: z
          .enum(COMMAND_POLICIES)
          .optional()
          .describe(
            "ask: every command asks. routine: the repo's test, build, lint and typecheck scripts and everyday git and gh run without asking. allow: everything runs"
          ),
        standup: z.boolean().optional().describe("The daily standup"),
      }),
      execute: async (input) => {
        const current = store.projects.get(project.id) ?? project;
        const patch: Partial<ProjectPolicy> = {
          ...(input.merge ? { mergePolicy: input.merge } : {}),
          ...(input.low_risk_only === undefined
            ? {}
            : { lowRiskOnly: input.low_risk_only }),
          ...(input.max_task_bots ? { maxTaskBots: input.max_task_bots } : {}),
          ...(input.commands ? { commandPolicy: input.commands } : {}),
          ...(input.standup === undefined ? {} : { standup: input.standup }),
        };
        const summary = describePolicy({ ...current, ...patch });
        if (Object.keys(patch).length === 0) {
          return `Nothing to change. ${summary}`;
        }
        if (
          loosens(current, patch) &&
          !(await approvals.request({
            botId: bot.id,
            conversationId,
            signal,
            tool: "set_project_policy",
            title: `change how ${project.name} runs`,
            detail: summary,
          }))
        ) {
          return `${human} kept the policy as it was.`;
        }
        services.projects.patchProject(project.id, () => patch);
        note(`Changed how ${project.name} runs`, summary);
        await projects.policyChanged(project.id);
        return `Done. ${summary}`;
      },
    }),

    save_repo_notes: tool({
      description:
        "Save your notes on working in this repo: how to build, test, lint and typecheck, the layout, conventions, gotchas. Every task bot reads them. Pass the whole updated notes; what you leave out is dropped. Keep them current as you and your task bots learn.",
      inputSchema: z.object({ notes: z.string() }),
      execute: ({ notes }) => {
        services.projects.patchProject(project.id, () => ({
          notes: notes.trim(),
        }));
        chat.post({
          kind: "event",
          conversationId,
          botId: bot.id,
          icon: "memory",
          text: "Updated the repo notes",
          detail: notes.trim(),
        });
        return "Saved. Task bots get them from their next turn.";
      },
    }),

    flag_for_human: tool({
      description: `Interrupt ${human} with a short message, for exceptions only: a decision only they can make, a task blocked on them, or risky work they should look at. Everything else waits for the digest. The message is sent as is, so don't repeat it in your reply.`,
      inputSchema: z.object({ message: z.string() }),
      execute: ({ message }) => {
        chat.post({
          kind: "bot",
          conversationId: directConversationId(bot.id),
          botId: bot.id,
          text: message.trim(),
        });
        return `Sent. ${human} has been notified.`;
      },
    }),
  };
}

/** The policy in a few lines, for approvals and the chief. */
export function describePolicy(policy: ProjectPolicy) {
  return [
    `Merging: ${MERGE_POLICY_LABELS[policy.mergePolicy ?? "human"]}${policy.lowRiskOnly && (policy.mergePolicy ?? "human") !== "human" ? " (low risk only)" : ""}`,
    `Task bots at once: ${maxTaskBotsOf(policy)}`,
    `Commands: ${COMMAND_POLICY_LABELS[policy.commandPolicy ?? "ask"]}`,
    `Daily standup: ${policy.standup === false ? "off" : "on"}`,
  ].join("\n");
}
