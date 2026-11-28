import { randomUUID } from "node:crypto";
import { isBackgroundJob } from "@/agent/background-work";
import type { Item } from "@/shared/types";
import type { Store } from "@/store";

// Every job a bot is given stays written down until it finishes, so quitting
// the app (or a crash) doesn't lose work: the next launch queues it again.
// An entry only goes once what became of it is settled, never just because
// it was read, so a crash while restoring loses nothing either.

export type Job = {
  botId: string;
  conversationId: string;
  /**
   * Why the bot is taking a turn. "wake" is an assignment or a report to act
   * on; "message" is a teammate's message, handled right away with message_bot
   * or after the bot's current work.
   */
  kind: "user" | "routine" | "mention" | "intro" | "wake" | "message";
  /** Appended to the history as the latest user turn. */
  trigger: string | null;
  /** The routine a "routine" job runs. Its prompt is written when the run starts, with its latest notes. */
  routineId?: string;
  hops: number;
  /** Set on a job picked back up after being cut off, so it's only resumed once. */
  resumed?: boolean;
  /**
   * Whether it's background work, when its kind alone doesn't say: a
   * teammate's queued message is, if the turn that sent it was (see background-work.ts).
   */
  background?: boolean;
  /**
   * The teammate waiting on this turn's reply through message_bot. If the app
   * closes partway, they've stopped waiting, so the resumed turn answers them
   * with a message instead.
   */
  repliesTo?: string;
  /**
   * Set when the human's message folded into a turn the app started (see
   * foldInto): the turn answers them too, so it speaks up like theirs would.
   */
  withHuman?: boolean;
  /**
   * The message an outside caller (an `ngb ask`) is waiting on the answer to.
   * Its turn is its own: it never merges with another, and answers only that.
   */
  messageId?: string;
};

export type LoggedJob = Job & { id: string };

type Entry = { job: LoggedJob; started: boolean };

/** Kinds of turn that read a chat as it is when they start, so one can stand in for several. */
const FOLDING_KINDS: ReadonlySet<Job["kind"]> = new Set([
  "user",
  "mention",
  "wake",
  "message",
]);

const folds = (job: Job) =>
  FOLDING_KINDS.has(job.kind) && job.messageId === undefined;

/** Whether the human is in on a turn: their message, or replies to it in a group. */
const humanFacing = (job: Job) => job.kind === "user" || job.kind === "mention";
const withHuman = (job: Job) => humanFacing(job) || job.withHuman === true;

/** A waiting turn that also takes on `job`: its trigger goes under the turn's own. */
function absorb(into: LoggedJob, job: Job): LoggedJob {
  const trigger =
    into.trigger && job.trigger && !into.trigger.includes(job.trigger)
      ? `${into.trigger}\n\n${job.trigger}`
      : (into.trigger ?? job.trigger);
  // An assignment or report stays one, so a task bot's turn still reaches its chief.
  const kind =
    into.kind === "wake" || job.kind === "wake"
      ? "wake"
      : ([into, job].find(humanFacing)?.kind ?? into.kind);
  const human = withHuman(into) || withHuman(job);
  return {
    ...into,
    kind,
    trigger,
    hops: Math.min(into.hops, job.hops),
    // Once the human is in on it, it isn't background work and it isn't silent.
    background:
      isBackgroundJob(into) && isBackgroundJob(job) ? into.background : false,
    ...(human && kind !== "user" && kind !== "mention"
      ? { withHuman: true }
      : {}),
  };
}

/**
 * Where a new job goes when its bot already has turns running or waiting.
 * Every bot turn starts by reading its chat, so one waiting turn in a chat
 * already sees whatever lands there before it starts: a second turn for a
 * report, a teammate's message or the human's next line would only read the
 * same chat again. So it folds into the waiting one (`into`, which becomes
 * `as`, its trigger added on), and a chief hearing from four task bots while
 * it reviews a fifth takes one more turn, not four. A routine's waiting or
 * running run covers its next one, so a routine due every few minutes doesn't
 * pile up behind a slow run, a busy bot or a pause. An outside caller's
 * message is the exception: it always gets a turn of its own, so the answer
 * it gets back is only to what it asked. A turn held for its plan (`parked`)
 * takes in only background work, so the human's message never waits with it.
 */
export function foldInto(
  queue: readonly LoggedJob[],
  job: Job,
  {
    running,
    parked = () => false,
  }: { running?: LoggedJob; parked?: (id: string) => boolean } = {}
): { into: LoggedJob; as: LoggedJob } | undefined {
  if (job.kind === "routine") {
    const into = [running, ...queue].find(
      (queued) =>
        queued?.kind === "routine" && queued.routineId === job.routineId
    );
    return into ? { into, as: into } : undefined;
  }
  if (!folds(job)) {
    return;
  }
  const into = queue.find(
    (queued) =>
      folds(queued) &&
      queued.conversationId === job.conversationId &&
      (isBackgroundJob(job) || !parked(queued.id))
  );
  return into ? { into, as: absorb(into, job) } : undefined;
}

const KEY = "unfinishedJobs";

/**
 * The part of a chat a turn reads. Messages that other queued turns will
 * answer are left to them, and a turn answering an outside caller's message
 * reads up to that message (and its own work after it, if it was cut off), so
 * independent callers each get an answer to what they asked.
 */
export function scopeHistory(
  items: readonly Item[],
  answering: string | undefined,
  answeredByOthers: ReadonlySet<string>
): Item[] {
  const own =
    answering === undefined
      ? -1
      : items.findIndex((item) => item.id === answering);
  return items.filter(
    (item, index) =>
      item.kind !== "user" ||
      !(answeredByOthers.has(item.id) || (own >= 0 && index > own))
  );
}

/** Enough of an outside caller's message for its turn to tell which one it answers. */
const QUOTE_CHARS = 120;

/**
 * The prompt for a turn answering an outside caller's message. It names the
 * message, since replies to earlier work can land after it in the chat.
 */
export function answerTrigger(message: { text: string; source?: string }) {
  const [first = ""] = message.text.trim().split("\n");
  const quote =
    first.length > QUOTE_CHARS ? `${first.slice(0, QUOTE_CHARS - 1)}…` : first;
  return `[Answer the message sent from ${message.source ?? "outside the app"} above, the one that starts "${quote}".]`;
}

export function createTurnLog(store: Store) {
  const read = () => store.readState<Entry[]>(KEY) ?? [];
  const write = (entries: Entry[]) => store.writeState(KEY, entries);

  return {
    /** Writes a job down; `started` for one that runs right away instead of waiting its turn. */
    add(job: Job, { started = false } = {}): LoggedJob {
      const logged = { ...job, id: randomUUID() };
      write([...read(), { job: logged, started }]);
      return logged;
    },

    start(id: string) {
      write(
        read().map((entry) =>
          entry.job.id === id ? { ...entry, started: true } : entry
        )
      );
    },

    /** Puts a job that was cut off back in line, in its old place under its old id. */
    requeue(job: LoggedJob) {
      write(
        read().map((entry) =>
          entry.job.id === job.id ? { job, started: false } : entry
        )
      );
    },

    /** Rewrites a job that's still waiting (another folded into it), keeping whether it had started. */
    update(job: LoggedJob) {
      write(
        read().map((entry) =>
          entry.job.id === job.id ? { ...entry, job } : entry
        )
      );
    },

    finish(...ids: string[]) {
      const done = new Set(ids);
      write(read().filter((entry) => !done.has(entry.job.id)));
    },

    /** Everything unfinished, oldest first. Reading it changes nothing. */
    entries: (): Entry[] => read(),
  };
}
