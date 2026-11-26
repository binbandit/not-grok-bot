import type {
  EventIcon,
  EventItem,
  Item,
  QuietRun,
  Routine,
} from "@/shared/types";

// A routine is a check a bot runs on its own, and most checks find nothing new.
// Those stay quiet: the chat isn't marked unread, nobody is notified, and the
// run folds into one faint line. These are the pure decisions behind that.

/** Enough for ids and short notes; a bot that needs more should keep less. */
export const ROUTINE_STATE_LIMIT = 2000;
const STEP_TEXT_LIMIT = 280;
const TRAILING_PERIOD = /\.+$/u;

/** Activity a run leaves behind that can fold away without losing anything that matters. */
const TRACE_ICONS = new Set<EventIcon>([
  "routine",
  "terminal",
  "browser",
  "file",
  "memory",
  "skill",
  "connector",
]);
const isTrace = (item: Item) =>
  item.kind === "bot" ||
  item.kind === "thoughts" ||
  (item.kind === "event" && TRACE_ICONS.has(item.icon));

/** The latest turn's prompt for a routine run: its notes from last time, and how to stay quiet. */
export function routineTrigger(routine: Routine, human: string): string {
  const notes = routine.state?.trim();
  return [
    `[Your routine "${routine.name}" is running now. Do it end to end on your own.`,
    notes
      ? `- Your notes from earlier runs:\n${notes}`
      : "- You have no notes from earlier runs yet.",
    `- Tell ${human} only what's new and worth their attention, in one short message. If nothing is, call nothing_to_report instead of writing anything, and they won't be disturbed.`,
    "- Before you finish, save what you'll need next time to tell what's new (ids of what you saw, what you've already reported) with save_routine_state.]",
    routine.instructions,
  ].join("\n");
}

/**
 * Whether a finished run stays quiet. The bot says so with nothing_to_report
 * (or by saying nothing at all), and the run left only activity that can fold
 * away. Anything that involved the human or a teammate (an approval, a
 * question, a file, a message, an error) speaks up, and so does a stopped run.
 */
export function isQuietRun(run: {
  saidNothingNew: boolean;
  items: readonly Item[];
  aborted: boolean;
}): boolean {
  if (run.aborted || !run.items.every(isTrace)) {
    return false;
  }
  return (
    run.saidNothingNew ||
    !run.items.some((item) => item.kind === "bot" && item.text.trim())
  );
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const stepOf = (item: Item): QuietRun["steps"][number] | null => {
  if (item.kind === "event") {
    return { icon: item.icon, text: item.text };
  }
  if (item.kind === "bot" && item.text.trim()) {
    const text = item.text.trim();
    return {
      icon: "info",
      text:
        text.length > STEP_TEXT_LIMIT
          ? `${text.slice(0, STEP_TEXT_LIMIT - 1)}…`
          : text,
    };
  }
  return null;
};

/**
 * What a quiet run turns into: its items go, and one line takes their place.
 * The same routine's earlier quiet line goes too when nothing has happened in
 * the chat since, so a check every ten minutes keeps a single line up to date.
 */
export function foldQuietRun(run: {
  routine: Routine;
  /** What the bot said it checked, from nothing_to_report. */
  checked: string | null;
  /** Everything the run posted, oldest first. */
  items: readonly Item[];
  /** The run's own "Running routine" line, which the faint line replaces. */
  startId: string;
  /** The chat before and around the run, oldest first; the run's items are skipped. */
  chat: readonly Item[];
  at: number;
}): {
  remove: string[];
  line: Pick<EventItem, "kind" | "icon" | "text" | "quietRun">;
} {
  const mine = new Set(run.items.map((item) => item.id));
  const earlier: string[] = [];
  const others = run.chat.filter((item) => !mine.has(item.id));
  for (let i = others.length - 1; i >= 0; i--) {
    const item = others[i];
    if (item?.kind !== "event" || !item.quietRun) {
      break;
    }
    if (item.quietRun.routineId === run.routine.id) {
      earlier.push(item.id);
    }
  }
  const checked = run.checked?.trim().replace(TRAILING_PERIOD, "");
  return {
    remove: [...earlier, ...mine],
    line: {
      kind: "event",
      icon: "routine",
      text: checked
        ? `Checked ${checked} at ${clock(run.at)}, nothing new`
        : `Ran "${run.routine.name}" at ${clock(run.at)}, nothing new`,
      quietRun: {
        routineId: run.routine.id,
        steps: run.items
          .filter((item) => item.id !== run.startId)
          .flatMap((item) => stepOf(item) ?? []),
      },
    },
  };
}
