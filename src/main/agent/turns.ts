import { randomUUID } from "node:crypto";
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
   * The message an outside caller (an `ngb ask`) is waiting on the answer to.
   * Its turn is its own: it never merges with another, and answers only that.
   */
  messageId?: string;
};

export type LoggedJob = Job & { id: string };

type Entry = { job: LoggedJob; started: boolean };

/**
 * The job already waiting in a bot's queue that covers a new one, if any. A
 * pending turn in a chat already sees every newer message there, so a second
 * one for the same reason adds nothing (and @mention chains would multiply).
 * A pending run of a routine covers its next run too, so a routine due every
 * few minutes doesn't pile up while its bot is busy or the team is paused. An
 * outside caller's message is the exception: it always gets a turn of its
 * own, so the answer it gets back is only to what it asked.
 */
export function coveredBy(queue: readonly LoggedJob[], job: Job) {
  if (job.kind === "routine") {
    return queue.find(
      (queued) =>
        queued.kind === "routine" && queued.routineId === job.routineId
    );
  }
  const merges = (candidate: Job) =>
    (candidate.kind === "user" || candidate.kind === "mention") &&
    candidate.messageId === undefined;
  if (merges(job)) {
    return queue.find(
      (queued) => merges(queued) && queued.conversationId === job.conversationId
    );
  }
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

    finish(...ids: string[]) {
      const done = new Set(ids);
      write(read().filter((entry) => !done.has(entry.job.id)));
    },

    /** Everything unfinished, oldest first. Reading it changes nothing. */
    entries: (): Entry[] => read(),
  };
}
