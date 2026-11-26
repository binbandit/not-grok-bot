import type { TaskStage } from "@/shared/policy";
import type { Risk, ShippedTask } from "@/shared/types";

// Task bots report to their chief; the human hears in batches. A digest goes
// out when a batch of work has settled (nothing working, queued or waiting on
// the chief), and a standup each morning. Both are built from the tasks' state
// rather than written by the model, so the counts and links are always right.

export type DigestTask = {
  name: string;
  title: string;
  stage: TaskStage;
  /** How the stage reads, e.g. "Checks running". */
  label: string;
  risk?: Risk;
  reason?: string;
  url?: string | null;
  blocker?: string;
  /** When it last finished or got stuck. */
  settledAt?: number;
};

/** How many of each list a digest spells out before "and 3 more". */
const LIST_LIMIT = 8;
const PR_NUMBER = /\/pull\/(?<number>\d+)/u;

const link = (url: string | null | undefined) => {
  if (!url) {
    return "";
  }
  const number = PR_NUMBER.exec(url)?.groups?.number;
  return ` · [${number ? `#${number}` : "PR"}](${url})`;
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function section<T>(title: string, items: T[], line: (item: T) => string) {
  if (items.length === 0) {
    return "";
  }
  const shown = items.slice(0, LIST_LIMIT).map((item) => `- ${line(item)}`);
  const more = items.length - LIST_LIMIT;
  return [
    `**${title}**`,
    ...shown,
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

export type DigestInput = {
  kind: "batch" | "standup";
  projectName: string;
  /** What merged in the period the digest covers, oldest first. */
  shipped: ShippedTask[];
  /** The project's task bots as they stand. */
  tasks: DigestTask[];
  queued: number;
};

/** The digest as the chief sends it: a headline with counts, then what's in each list. */
export function composeDigest({
  kind,
  projectName,
  shipped,
  tasks,
  queued,
}: DigestInput): string {
  const ready = tasks.filter((task) => task.stage === "ready");
  const blocked = tasks.filter((task) => task.stage === "blocked");
  const inFlight = tasks.filter(
    (task) => task.stage !== "ready" && task.stage !== "blocked"
  );
  const counts = [
    shipped.length > 0 || kind === "standup" ? `${shipped.length} shipped` : "",
    ready.length > 0 ? `${ready.length} ready for you` : "",
    blocked.length > 0 ? `${blocked.length} blocked` : "",
    inFlight.length > 0 ? `${inFlight.length} in flight` : "",
    queued > 0 ? `${queued} queued` : "",
  ].filter(Boolean);
  const headline =
    kind === "batch"
      ? `**Batch done in ${projectName}:** ${counts.join(", ")}.`
      : `**Standup for ${projectName}:** ${counts.join(", ")} since yesterday.`;
  const riskOf = (risk?: Risk, reason?: string) =>
    risk ? ` · ${risk} risk${reason ? `: ${reason}` : ""}` : "";
  return [
    headline,
    section(
      "Shipped",
      shipped,
      (task) =>
        `${task.name}: ${task.title}${task.risk ? ` · ${task.risk} risk` : ""}${task.by === "policy" ? " · merged by policy" : ""}${link(task.url)}`
    ),
    section(
      "Ready for you",
      ready,
      (task) =>
        `${task.name}: ${task.title}${riskOf(task.risk, task.reason)}${link(task.url)}`
    ),
    section(
      "Blocked",
      blocked,
      (task) =>
        `${task.name}: ${task.title}${task.blocker ? `. ${task.blocker}` : ""}`
    ),
    kind === "standup"
      ? section(
          "In flight",
          inFlight,
          (task) => `${task.name}: ${task.title} · ${task.label.toLowerCase()}`
        )
      : "",
    queued > 0 && kind === "standup"
      ? `${plural(queued, "task")} queued behind them.`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The first line, for the notification. */
export const digestHeadline = (digest: string) =>
  (digest.split("\n")[0] ?? "").replaceAll("**", "");

/**
 * Whether a batch just settled with news in it: nothing is working, queued or
 * on its way in, and since the last digest something merged under the policy
 * or became ready or blocked. Merges the human did themselves aren't news.
 */
export function digestDue({
  tasks,
  queued,
  shipped,
  since,
}: {
  tasks: Pick<DigestTask, "stage" | "settledAt">[];
  queued: number;
  shipped: Pick<ShippedTask, "by" | "at">[];
  since: number;
}): boolean {
  const settled =
    queued === 0 &&
    tasks.every((task) => task.stage === "ready" || task.stage === "blocked");
  return (
    settled &&
    (shipped.some((task) => task.by === "policy" && task.at > since) ||
      tasks.some((task) => (task.settledAt ?? 0) > since))
  );
}

/** Once a day, from `hour` local time: due when the last one was before today's. */
export function standupDue(now: Date, last: number, hour = 9): boolean {
  const today = new Date(now);
  today.setHours(hour, 0, 0, 0);
  return now >= today && last < today.getTime();
}

/** Shipped tasks are kept this long, enough for a standup after a long weekend. */
export const SHIPPED_KEEP_MS = 4 * 24 * 60 * 60 * 1000;
