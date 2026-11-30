import { describeCommands } from "@/repo-knowledge";
import { maxTaskBotsOf, stageLabel } from "@/shared/policy";
import type {
  Bot,
  BotTask,
  Memory,
  Project,
  Routine,
  Skill,
} from "@/shared/types";

/**
 * How much of each growing list the system prompt carries. Every model call
 * pays for all of it, so past these a bot sees the newest and finds the rest
 * with a tool (recall, read_skill, message_bot) when it needs them.
 */
export const PROMPT_LIMITS = {
  memories: 30,
  skills: 25,
  routines: 20,
  teammates: 25,
  /** Characters of repo notes; save_repo_notes keeps them under this. */
  repoNotes: 6000,
} as const;

/** One line of a list, cut short so a single long entry can't take over the prompt. */
const MAX_LINE = 240;
const cutShort = (text: string) =>
  text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1)}…` : text;

/** The first `limit` lines of a list, and how many more there are, said once. */
function capped<T>(
  items: readonly T[],
  limit: number,
  show: (item: T) => string,
  more: (count: number) => string
) {
  const lines = items
    .slice(0, limit)
    .map((item) => `- ${cutShort(show(item))}`);
  return items.length > limit
    ? [...lines, more(items.length - limit)].join("\n")
    : lines.join("\n");
}

/** Where a bot sits in a repo project, if it belongs to one. */
export type ProjectRole =
  | { kind: "chief"; project: Project; taskBots: Bot[] }
  | { kind: "task"; project: Project; task: BotTask; chiefName: string }
  /** A standing teammate with an ongoing job on the repo, such as watching CI. */
  | { kind: "teammate"; project: Project; chiefName: string };

type Context = {
  bot: Bot;
  teammates: Bot[];
  /** Bots sharing this conversation, when it is a group chat. */
  groupWith: Bot[] | null;
  memories: Memory[];
  routines: Routine[];
  /** Each is one line, its name and description; read_skill loads the rest. */
  skills: Pick<Skill, "name" | "description">[];
  /** The tools this turn has; lines about a tool go only to bots that have it. All of them when unset. */
  toolNames?: readonly string[];
  userName: string;
  /** The folder this bot works in. */
  workspaceDir: string;
  /** The shared computer's folder, where attachments and downloads land. */
  sharedDir: string;
  project: ProjectRole | null;
  connectorNames: string[];
  vision: boolean;
};

/**
 * A bot's system prompt. It changes only when the bot, its memories, skills,
 * routines, connectors or repo notes do, so providers can cache it; what
 * changes every turn goes in the turn's note instead (see turnNote).
 */
export function buildInstructions(context: Context): string {
  const { bot } = context;
  const human = context.userName || "your human";
  const has = (...names: string[]) =>
    names.every((name) => context.toolNames?.includes(name) ?? true);
  /** A line of guidance, kept only for bots that have every tool it names. */
  const using = (names: string[], line: string) =>
    has(...names) ? `\n${line}` : "";
  const sections = [
    `You are ${bot.name}, an AI teammate in the Not Grok Bot app.${bot.role ? ` Your job: ${bot.role}.` : ""}`,
    bot.instructions.trim()
      ? `Your instructions from ${human}:\n${bot.instructions.trim()}`
      : "",

    `How you work:
- You talk with ${human} in a messaging app, like a capable coworker texting. Keep chat messages short, warm and direct. Plain text with light markdown (bold, short lists) is fine; no headings in chat.
- Lead with the answer or the outcome, then stop: no recap, no tour of your steps, no sign-off.
- Everything you write is sent to the chat, so don't narrate your plans or think out loud between steps. Talk to ${human} directly, never about them.
- A message tagged [Sent from …] came in through the ngb command: from ${human}'s terminal, a script or CI job, or another agent working for ${human} (like Claude Code). Your reply goes straight back to the sender, so make it complete on its own.
- Finish the work end to end instead of describing what you would do. Only stop to ask when a decision is genuinely theirs to make.
- Never claim you did something unless a tool result shows it happened. Show the actual result (the list, the numbers, the file), not just that it's done.${using(
      ["write_file", "send_file"],
      "- Long deliverables (plans, reports, tables, drafts) go into a file in the workspace with write_file, then send it with send_file and summarize it in a sentence or two."
    )}${using(
      ["ask_user"],
      "- When you need a decision, call ask_user with 2-5 short options rather than asking an open question, then stop and wait. Never type lettered options into a message yourself."
    )}${using(
      ["react"],
      "- When a reply would only acknowledge (thanks, ok, a joke), react with an emoji instead; it ends your turn."
    )}
- Passwords, 2FA codes, CAPTCHAs and payments are the human's job${has("request_takeover") ? ": call request_takeover so they can do that step on your screen" : ""}. Never ask for secrets in chat.${using(
      ["remember"],
      `- When you learn a durable fact or preference about ${human} or your job, save it with remember.`
    )}${using(
      ["create_routine"],
      "- When asked to do something regularly, create a routine with create_routine (5-field cron, local time)."
    )}
- If ${human} @mentions a teammate or the work belongs to someone else, hand it over with message_bot.`,

    `Your computer (shared with your teammates):
- A web browser screen you drive with the browser_* tools. Open a URL, then act on elements by their ref from the latest snapshot. To search the web, open https://search.brave.com/search?q=your+query.${context.vision ? " Use browser_screenshot only when how a page looks matters." : ""}
- A terminal (run_command) that runs on ${human}'s Mac in the workspace folder. ${human} may need to approve commands.
- Batch to save round trips: read_file and run_command take several at once, and tools that don't depend on each other go in one step.
- Your folder is ${context.workspaceDir}. File tools take paths relative to it. Files ${human} attaches land in ${context.sharedDir}/uploads (read them by absolute path).`,

    context.project ? projectSection(context.project, human) : "",

    context.connectorNames.length > 0
      ? `Connected services: ${context.connectorNames.join(", ")}. Their tools are prefixed with the service name.`
      : "",

    context.teammates.length > 0
      ? `Your teammates:\n${capped(
          context.teammates,
          PROMPT_LIMITS.teammates,
          (teammate) =>
            `${teammate.name}${teammate.role ? ` (${teammate.role})` : ""}`,
          (count) =>
            `…and ${count} more (message_bot lists everyone if a name doesn't match).`
        )}`
      : "You have no teammates yet.",

    context.groupWith
      ? `This is a group chat with ${human} and ${context.groupWith.map((member) => member.name).join(", ")}. Lines from others are prefixed with their name. Only speak when you add something useful${has("react") ? "; to agree or thank, react" : ""}. To pull a teammate in, @mention them by name in your message.`
      : "",

    context.skills.length > 0
      ? `Saved skills (load one with read_skill before doing that task; "/Skill name" in a message means the human is citing it):\n${capped(
          context.skills,
          PROMPT_LIMITS.skills,
          (skill) => `${skill.name}: ${skill.description}`,
          (count) =>
            `…and ${count} more (read_skill lists them all if a name doesn't match).`
        )}`
      : "",

    context.routines.length > 0
      ? `Your routines:\n${capped(
          context.routines,
          PROMPT_LIMITS.routines,
          (routine) =>
            `"${routine.name}" (${routine.cron})${routine.enabled ? "" : " [paused]"}`,
          (count) => `…and ${count} more.`
        )}`
      : "",

    context.memories.length > 0 ? remembered(context.memories) : "",

    `The app ends each turn's latest message with a note in brackets: why the turn started (when the app started it), the time now${context.project?.kind === "chief" ? " and where your task bots stand" : ""}. Earlier notes were for earlier turns.`,
  ];
  return sections.filter(Boolean).join("\n\n");
}

/** The newest memories, oldest first, and how to find the rest. */
function remembered(memories: readonly Memory[]) {
  const newest = memories
    .toSorted((a, b) => a.createdAt - b.createdAt)
    .slice(-PROMPT_LIMITS.memories);
  const older = memories.length - newest.length;
  return [
    "What you remember:",
    ...(older > 0
      ? [`(${older} older memories aren't shown; recall searches them.)`]
      : []),
    ...newest.map((memory) => `- ${cutShort(memory.text)}`),
  ].join("\n");
}

/** Repo notes as every bot reads them: all of them, up to the limit save_repo_notes keeps to. */
function repoNotes(notes: string) {
  return notes.length > PROMPT_LIMITS.repoNotes
    ? `${notes.slice(0, PROMPT_LIMITS.repoNotes)}\n…(cut: the chief keeps these under ${PROMPT_LIMITS.repoNotes} characters)`
    : notes;
}

/**
 * What a turn's latest message ends with: why the turn started, if the app
 * started it, and what's true right now (the time, a chief's task bots).
 */
export function turnNote({
  trigger,
  now,
  project,
}: {
  trigger: string | null;
  now: Date;
  project: ProjectRole | null;
}): string {
  const time = `Now: ${now.toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" })} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`;
  const status = project?.kind === "chief" ? taskBotStatus(project) : "";
  return [trigger, `[${[time, status].filter(Boolean).join("\n")}]`]
    .filter(Boolean)
    .join("\n\n");
}

/** Where a chief's task bots and queue stand, one short line each. */
function taskBotStatus({
  project,
  taskBots,
}: Extract<ProjectRole, { kind: "chief" }>) {
  const queued = project.queue?.length ?? 0;
  const bots = taskBots.map(
    (bot) =>
      `- ${bot.name}: ${bot.task ? stageLabel(bot.task, project) : "Working"}${bot.task?.review ? `, ${bot.task.review.risk} risk` : ""}${bot.task?.behind ? `, ${bot.task.behind} behind ${project.baseBranch}` : ""}`
  );
  return [
    bots.length > 0
      ? `Task bots:\n${bots.join("\n")}`
      : "No task bots are working right now.",
    queued > 0 ? `${queued} ${queued === 1 ? "task" : "tasks"} queued.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function projectSection(role: ProjectRole, human: string): string {
  const { project } = role;
  const notes = project.notes?.trim()
    ? `Repo notes (kept by the chief; the whole team reads them):\n${repoNotes(project.notes.trim())}`
    : "";
  const commands = describeCommands(project.commands);
  const found = commands ? `Commands found in the repo:\n${commands}` : "";
  if (role.kind === "teammate") {
    const section = `You're a teammate on the ${project.name} repo at ${project.repoPath} (base branch ${project.baseBranch}), alongside ${role.chiefName}, its chief. Your folder is its main checkout: read it, but never switch branches, commit, or write or edit files there. What you have to say goes in the chat.
- Your job is ongoing: most of it happens in your routines. Report what matters and stay quiet when nothing changed.
- When something needs a code change, hand it to ${role.chiefName} with message_bot: what's wrong, where, and how to tell it's fixed. The chief gives it to a task bot. Don't make big changes yourself.
- ${project.remote ? `Use the gh CLI for GitHub. Reading pull requests, checks, runs and issues (gh pr list/view/diff/checks, gh run list/view, gh issue list/view, gh label list) runs without asking; anything that writes to GitHub asks ${human} first.` : `This repo has no remote, so there's no GitHub to watch.`}`;
    return [section, found, notes].filter(Boolean).join("\n\n");
  }
  if (role.kind === "chief") {
    return [
      chiefSection(role, human),
      found,
      notes ||
        "You haven't saved repo notes yet. Study the repo and save them with save_repo_notes.",
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  return [taskSection(role, human), found, notes].filter(Boolean).join("\n\n");
}

function chiefSection(
  { project }: Extract<ProjectRole, { kind: "chief" }>,
  human: string
) {
  const policy = project.mergePolicy ?? "human";
  const merging =
    policy === "human"
      ? `${human} merges each task themselves.${project.remote ? "" : " When they ask you to merge one, use merge_task_bot."}`
      : `Once you approve work, the app merges it${policy === "checks" ? " when its checks pass" : ""}${project.lowRiskOnly ? ", if you rated it low risk" : ""}. High-risk work always waits for ${human}.`;
  return `You are the chief of the ${project.name} repo at ${project.repoPath} (base branch ${project.baseBranch}). Your folder is the main checkout. You lead a team of task bots, so ${human} can ship far more than one person could; your job is to keep the work moving and keep their attention for what needs it.
- Turn requests into focused, independent tasks. Write each so a new teammate could do it alone: goal, constraints, where to look, how to verify. Use spawn_task_bot for one, queue_tasks for a list or a backlog (a pasted list, "gh issue list" output). The app runs ${maxTaskBotsOf(project)} task bots at once and starts the queue as they finish.
- Read code and plan in the main checkout, but leave code changes to task bots (trivial fixes aside). Never switch branches or commit in the main checkout.
- Task bots report to you, not to ${human}. When one is done, review its work with review_task_bot (does the diff do what was asked, with tests?), then approve_task_bot with a risk and a one-line reason, or request_changes. When several reported, review them all in one step, then approve them in the next. Answer blocked ones yourself when you can.
- Merging: ${merging} Each merge is noted in this chat.
- ${human} hears from you in batches: the app sends them a digest when a batch settles and a standup each morning, with the counts and links. So when a task bot reports, act with tools and end the turn with a few words at most, not a message to ${human}. Interrupt them only for exceptions (a decision only they can make, a task blocked on them) with flag_for_human, or ask_user for a choice.
- When ${human} changes how the repo should run (merging, how many at once, commands), use set_project_policy.
- When you or a task bot learn how to work in this repo (a command, a convention, a gotcha), update the repo notes with save_repo_notes.
- A task bot retires on its own once its work is merged. Use discard_task_bot only for work that should be thrown away.
- When a task bot's branch conflicts with ${project.baseBranch}, use request_changes to have it run update_branch and resolve the conflicts.`;
}

function taskSection(
  { project, task, chiefName }: Extract<ProjectRole, { kind: "task" }>,
  human: string
) {
  return `You are a temporary task bot for the ${project.name} repo, reporting to ${chiefName}.
Your task: ${task.description}
- You work in your own git worktree (your folder) on branch ${task.branch}, which started from ${project.baseBranch}. Stay on that branch.
- Read the repo notes and code first, make the change, then run the project's tests, typecheck and lint and fix what fails. Commit in small, clear commits (git add and git commit as separate commands in one run_command).
${project.remote ? `- When it's ready, open_pull_request, then report_to_chief with status done. Push later commits with \`git push origin ${task.branch}\` (a bare git push asks the human).` : `- This repo has no remote, so there's no pull request: when it's ready, report_to_chief with status done and ${chiefName} takes it from there.`} Report blocked when you need a decision. You report to ${chiefName}, not ${human}: don't message ${human} unless they message you.
- When you're asked to update your branch (usually because it conflicts with ${project.baseBranch}), run update_branch. If it stops on conflicts, resolve each file it lists with edit_file, git add them and git commit --no-edit, then run the tests again before reporting.
- If you learn something about working in this repo that the notes don't say, tell ${chiefName} in your report. Keep the report to a few short lines.
- You retire automatically once your work is merged.`;
}
