import type {
  BotTask,
  CommandPolicy,
  MergePolicy,
  Project,
  Risk,
} from "@/shared/types";

// A project's policies decide what the chief and the app may do without the
// human: merge approved work, start more task bots, run commands. One human
// decision covers a thousand pull requests instead of one click each.

export const DEFAULT_MAX_TASK_BOTS = 4;
/** More than this many at once on one repo mostly buys merge conflicts. */
export const MAX_TASK_BOTS = 12;

export const MERGE_POLICY_LABELS: Record<MergePolicy, string> = {
  human: "I merge each one",
  checks: "When the chief approves and checks pass",
  approved: "When the chief approves",
};

export const COMMAND_POLICY_LABELS: Record<CommandPolicy, string> = {
  ask: "Ask every time",
  routine: "Allow routine dev commands",
  allow: "Allow all",
};

/** The settings the human (or the chief, when told) changes about how a project runs. */
export type ProjectPolicy = Pick<
  Project,
  "mergePolicy" | "lowRiskOnly" | "maxTaskBots" | "commandPolicy" | "standup"
>;

/** How many task bots a project runs at once. */
export const maxTaskBotsOf = (project: Pick<Project, "maxTaskBots">) =>
  Math.min(
    MAX_TASK_BOTS,
    Math.max(1, Math.round(project.maxTaskBots ?? DEFAULT_MAX_TASK_BOTS))
  );

/** Whether a pull request's checks (or a local repo's own) have passed. */
export type ChecksState = "pass" | "fail" | "pending";

export type MergeDecision =
  | { action: "merge" }
  /** Run (or wait on) the checks, then decide again. */
  | { action: "check" }
  | {
      action: "hold";
      /**
       * policy: the human merges; risk: too risky to merge alone; checks:
       * they failed; unreviewed: nothing approved to merge; changed: the
       * branch isn't at the commit the chief approved.
       */
      reason: "policy" | "risk" | "checks" | "unreviewed" | "changed";
    };

/**
 * What happens to work the chief approved. High-risk changes always wait for
 * the human, whatever the policy, and "low risk only" holds medium ones too.
 */
export function mergeDecision(
  project: Pick<Project, "mergePolicy" | "lowRiskOnly">,
  risk: Risk,
  checks: ChecksState | null
): MergeDecision {
  const policy = project.mergePolicy ?? "human";
  if (policy === "human") {
    return { action: "hold", reason: "policy" };
  }
  if (risk === "high" || (risk === "medium" && project.lowRiskOnly)) {
    return { action: "hold", reason: "risk" };
  }
  if (policy === "approved" || checks === "pass") {
    return { action: "merge" };
  }
  return checks === "fail"
    ? { action: "hold", reason: "checks" }
    : { action: "check" };
}

/**
 * Whether the app may merge a task's approved work right now, decided again
 * from the latest copies just before every merge: the work is done and
 * approved, the branch is still at the commit the chief approved (`head` is
 * null when git or gh couldn't say), and the policy as it is now allows it.
 */
export function autoMergeDecision(
  project: Pick<Project, "mergePolicy" | "lowRiskOnly">,
  task: Pick<BotTask, "status" | "review">,
  head: string | null,
  checks: ChecksState | null
): MergeDecision {
  if (task.status !== "review" || !task.review) {
    return { action: "hold", reason: "unreviewed" };
  }
  if (!(head && task.review.sha === head)) {
    return { action: "hold", reason: "changed" };
  }
  return mergeDecision(project, task.review.risk, checks);
}

/** Whether a task bot takes up one of its project's slots: it's working, not waiting for one. */
export const isActive = (task: Pick<BotTask, "status" | "resume">) =>
  task.status === "working" && !task.resume;

const MERGE_RANK: Record<MergePolicy, number> = {
  human: 0,
  checks: 1,
  approved: 2,
};
const COMMAND_RANK: Record<CommandPolicy, number> = {
  ask: 0,
  routine: 1,
  allow: 2,
};

/**
 * Whether a change lets bots do more without the human (merge more, ask less).
 * The chief needs the human's OK for those; tightening never does.
 */
export function loosens(
  before: ProjectPolicy,
  patch: Partial<ProjectPolicy>
): boolean {
  const merge = (policy: ProjectPolicy) =>
    MERGE_RANK[policy.mergePolicy ?? "human"];
  const commands = (policy: ProjectPolicy) =>
    COMMAND_RANK[policy.commandPolicy ?? "ask"];
  const after = { ...before, ...patch };
  return (
    merge(after) > merge(before) ||
    commands(after) > commands(before) ||
    (Boolean(before.lowRiskOnly) && !after.lowRiskOnly)
  );
}

/**
 * Where a task stands for whoever reads about it. Under an auto-merge policy,
 * finished work is "reviewing" until the chief gives its verdict; when the
 * human merges, finished work is ready for them straight away. Work sent back
 * while every slot was taken is "queued" until one frees up.
 */
export type TaskStage =
  | "working"
  | "queued"
  | "reviewing"
  | "merging"
  | "ready"
  | "blocked";

export function taskStage(
  task: Pick<BotTask, "status" | "review" | "autoMerge" | "resume">,
  project: Pick<Project, "mergePolicy"> | undefined
): TaskStage {
  if (task.status === "working" && task.resume) {
    return "queued";
  }
  if (task.status !== "review") {
    return task.status;
  }
  if (task.autoMerge) {
    return "merging";
  }
  const auto = (project?.mergePolicy ?? "human") !== "human";
  return auto && !task.review ? "reviewing" : "ready";
}

export function stageLabel(
  task: Pick<BotTask, "status" | "review" | "autoMerge" | "prUrl" | "resume">,
  project: Pick<Project, "mergePolicy"> | undefined
): string {
  switch (taskStage(task, project)) {
    case "working":
      return "Working";
    case "queued":
      return "Queued";
    case "blocked":
      return "Blocked";
    case "reviewing":
      return "In review";
    case "merging":
      return task.autoMerge === "checks" ? "Checks running" : "Merging";
    case "ready":
      return task.prUrl ? "PR open" : "Ready to merge";
  }
}

export type TaskCounts = {
  /** Working, in review, or on its way in. */
  working: number;
  /** Waiting for the human. */
  ready: number;
  blocked: number;
  /** Queued tasks, and work sent back that waits for a slot. */
  queued: number;
};

export function countTasks(
  tasks: Pick<BotTask, "status" | "review" | "autoMerge" | "resume">[],
  project: Pick<Project, "mergePolicy" | "queue"> | undefined
): TaskCounts {
  const counts: TaskCounts = {
    working: 0,
    ready: 0,
    blocked: 0,
    queued: project?.queue?.length ?? 0,
  };
  for (const task of tasks) {
    const stage = taskStage(task, project);
    if (stage === "ready") {
      counts.ready++;
    } else if (stage === "blocked") {
      counts.blocked++;
    } else if (stage === "queued") {
      counts.queued++;
    } else {
      counts.working++;
    }
  }
  return counts;
}

/** "12 working · 3 ready · 2 queued", leaving out what's zero. */
export const describeCounts = (counts: TaskCounts) =>
  (
    [
      [counts.working, "working"],
      [counts.ready, "ready"],
      [counts.blocked, "blocked"],
      [counts.queued, "queued"],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(" · ");

const FIRST_LINE = /^[^\n]*/u;
const TITLE_LIMIT = 90;
/** Em dashes, en dashes and their kin, which titles show as a plain dash. */
const LONG_DASHES = /[\u2012-\u2015\u2212]/gu;
/** A dash standing between words (not one inside a word), and the space around it. */
const DASH_GAP = /\s+-(?:\s+-)*(?:\s+|$)|^-(?:\s+-)*\s+/gu;
const EDGE_SEPARATORS = /^[\s:-]+|[\s:-]+$/gu;

/**
 * A title as the app shows it: plain dashes only, and no empty parts, so a
 * trailing em dash goes, and two em dashes with nothing between read as one "-".
 */
export function tidyTitle(text: string) {
  return text
    .replace(/\s+/gu, " ")
    .replace(LONG_DASHES, "-")
    .replace(DASH_GAP, " - ")
    .replace(EDGE_SEPARATORS, "");
}

/** A task's short line: its title, or the start of its description. */
export function taskTitle(task: Pick<BotTask, "title" | "description">) {
  const line =
    tidyTitle(task.title ?? "") ||
    tidyTitle(FIRST_LINE.exec(task.description.trim())?.[0] ?? "");
  if (!line) {
    return "Untitled task";
  }
  return line.length > TITLE_LIMIT
    ? `${line.slice(0, TITLE_LIMIT - 1).trimEnd()}…`
    : line;
}
