import type { HistoryLine } from "@/agent/history";
import type { Item, ProviderId } from "@/shared/types";

// Providers cache a prompt by its exact start, so a bot's prompt in a chat
// should grow turn by turn: each turn's starts with everything the last one
// sent. A thread is what a bot was last shown in a chat. These are the pure
// parts: which items a turn reads, and whether the chat still lines up with
// the thread, so the next prompt can carry it on instead of starting over.

/** A turn reads at most this many items of a chat. */
export const HISTORY_ITEMS = 80;
/**
 * Past that, the oldest are dropped this many at a time rather than one per
 * turn, so the prompt starts the same way for many turns in a row.
 */
export const HISTORY_CHUNK = 40;
/** Notes pile up between the items; a thread this long starts over. */
const MAX_LINES = 2 * HISTORY_ITEMS;

/** The first line when older items were dropped, so the bot knows the chat goes back further. */
export const OLDER_LINE: HistoryLine = {
  id: "older",
  role: "user",
  text: "[Older messages in this chat aren't shown here.]",
};

export type ChatThread = {
  /** The item the thread reads from; none while the chat was empty. */
  anchor?: string;
  /** Everything the last turn was shown, oldest first, ending with its note. */
  lines: HistoryLine[];
  /**
   * What the bot itself added to the chat during that turn (its replies, the
   * files it sent). An engine that kept its own thread holds those already.
   */
  produced: string[];
  /** Who took that turn. */
  by: { provider: ProviderId; model: string };
};

/**
 * The items a turn reads, from the chat's newest `HISTORY_ITEMS + 1` (oldest
 * first; one more than it reads, to tell whether there are older ones). It
 * reads from where the thread started while that's in reach, and otherwise
 * from the newest `HISTORY_ITEMS - HISTORY_CHUNK` of a long chat.
 */
export function windowOf(
  latest: readonly Item[],
  anchor: string | undefined
): { items: Item[]; older: boolean } {
  const recent = latest.slice(-HISTORY_ITEMS);
  const from = anchor ? recent.findIndex((item) => item.id === anchor) : -1;
  const long = latest.length > HISTORY_ITEMS;
  const start = from >= 0 ? from : long ? HISTORY_ITEMS - HISTORY_CHUNK : 0;
  return { items: recent.slice(start), older: long || start > 0 };
}

/** Marks a turn's note as a line of the thread; it isn't a chat item. */
export const noteLine = (n: number, text: string): HistoryLine => ({
  id: `note:${n}`,
  role: "user",
  text,
});

const isNote = (line: HistoryLine) => line.id.startsWith("note:");

/**
 * How a turn's lines carry `thread` on: everything it showed (its notes
 * included), then what the chat added since. `since` leaves out what the bot
 * produced during that turn, for engines whose own thread holds it. Null when
 * the chat no longer lines up: an item was removed or changed, one appeared
 * among those already shown, the window moved on, or the thread got too long.
 */
export function continueThread(
  thread: ChatThread | undefined,
  lines: readonly HistoryLine[]
): { lines: HistoryLine[]; since: HistoryLine[] } | null {
  if (!thread) {
    return null;
  }
  const shown = thread.lines.filter((line) => !isNote(line));
  const linesUp = shown.every(
    (line, i) => lines[i]?.id === line.id && lines[i]?.text === line.text
  );
  if (!linesUp) {
    return null;
  }
  const added = lines.slice(shown.length);
  const produced = new Set(thread.produced);
  // A quiet routine run folds its replies away, so its thread holds what the chat dropped.
  const kept = new Set(added.map((line) => line.id));
  if (thread.produced.some((id) => !kept.has(id))) {
    return null;
  }
  const carried = [...thread.lines, ...added];
  return carried.length > MAX_LINES
    ? null
    : {
        lines: carried,
        since: added.filter((line) => !produced.has(line.id)),
      };
}

/**
 * Threads kept by chat, the least recently used let go first once there are
 * more than `limit`, so a team with many chats keeps only the ones in use.
 * `drop` hears each one let go.
 */
export function keptThreads<T>(limit: number, drop: (thread: T) => void) {
  const threads = new Map<string, T>();
  return {
    get(key: string) {
      const kept = threads.get(key);
      if (kept !== undefined) {
        threads.delete(key);
        threads.set(key, kept);
      }
      return kept;
    },
    set(key: string, thread: T) {
      const replaced = threads.get(key);
      threads.delete(key);
      if (replaced !== undefined && replaced !== thread) {
        drop(replaced);
      }
      threads.set(key, thread);
      for (const [oldest, kept] of threads) {
        if (threads.size <= limit) {
          break;
        }
        threads.delete(oldest);
        drop(kept);
      }
    },
    delete(key: string) {
      const kept = threads.get(key);
      threads.delete(key);
      if (kept !== undefined) {
        drop(kept);
      }
    },
    clear() {
      for (const kept of threads.values()) {
        drop(kept);
      }
      threads.clear();
    },
  };
}
