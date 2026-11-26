import { randomUUID } from "node:crypto";
import type { Store } from "@/store";

// Every job a bot is given stays written down until it finishes, so quitting
// the app (or a crash) doesn't lose work: the next launch queues it again.

export type Job = {
  botId: string;
  conversationId: string;
  /**
   * Why the bot is taking a turn. "wake" is an assignment or a report to act
   * on; "message" is a teammate's message that arrived while the bot was busy.
   */
  kind: "user" | "routine" | "mention" | "intro" | "wake" | "message";
  /** Appended to the history as the latest user turn. */
  trigger: string | null;
  /** The routine a "routine" job runs. Its prompt is written when the run starts, with its latest notes. */
  routineId?: string;
  hops: number;
  /** Set on a job picked back up after being cut off, so it's only resumed once. */
  resumed?: boolean;
};

export type LoggedJob = Job & { id: string };

type Entry = { job: LoggedJob; started: boolean };

const KEY = "unfinishedJobs";

export function createTurnLog(store: Store) {
  const read = () => store.readState<Entry[]>(KEY) ?? [];
  const write = (entries: Entry[]) => store.writeState(KEY, entries);

  return {
    add(job: Job): LoggedJob {
      const logged = { ...job, id: randomUUID() };
      write([...read(), { job: logged, started: false }]);
      return logged;
    },

    start(id: string) {
      write(
        read().map((entry) =>
          entry.job.id === id ? { ...entry, started: true } : entry
        )
      );
    },

    finish(...ids: string[]) {
      const done = new Set(ids);
      write(read().filter((entry) => !done.has(entry.job.id)));
    },

    /** Hands over what the last session left unfinished, oldest first, and clears it. */
    takeAll(): Entry[] {
      const entries = read();
      write([]);
      return entries;
    },
  };
}
