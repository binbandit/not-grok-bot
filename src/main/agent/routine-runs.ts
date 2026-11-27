import type { ToolSet } from "ai";
import { tool } from "ai";
import { z } from "zod";
import {
  foldQuietRun,
  isQuietRun,
  ROUTINE_STATE_LIMIT,
  routineTrigger,
} from "@/agent/quiet-runs";
import { afterRun } from "@/routine-watch";
import type { Services } from "@/services";
import type { Routine } from "@/shared/types";
import { directConversationId } from "@/store";

/** How far back a quiet run looks for the line its last quiet run left. */
const TAIL_ITEMS = 40;

/** A routine run in progress, as its tools see it. */
export type RoutineRun = {
  routine: Routine;
  /** What the bot said it checked when it called nothing_to_report; null until then. */
  nothingNew: string | null;
};

/**
 * Starts a routine run in its bot's own chat. Until it finishes, the bot's
 * posts there don't mark the chat unread or notify. `finish` then decides: a
 * run that found nothing folds into one faint line; one with news speaks up.
 */
export function startRoutineRun(
  { store, chat }: Pick<Services, "store" | "chat">,
  routine: Routine
) {
  const conversationId = directConversationId(routine.botId);
  const hold = chat.hold(conversationId, routine.botId);
  const start = chat.post({
    kind: "event",
    conversationId,
    botId: routine.botId,
    icon: "routine",
    text: `Running routine "${routine.name}"`,
  });
  const run: RoutineRun = { routine, nothingNew: null };
  return {
    run,
    trigger: routineTrigger(routine, store.settings().userName || "your human"),
    finish(aborted: boolean) {
      const items = hold.ids().flatMap((id) => store.items.get(id) ?? []);
      // A run that got through has seen what woke it; a stopped or failed one wakes again next time.
      const latest = store.routines.get(routine.id);
      if (
        latest?.watched?.waking &&
        !aborted &&
        !items.some((item) => item.kind === "error")
      ) {
        store.routines.put({ ...latest, watched: afterRun(latest.watched) });
      }
      if (
        !isQuietRun({ saidNothingNew: run.nothingNew !== null, items, aborted })
      ) {
        // A stopped run's human is already looking; one with news speaks up now.
        hold.release(!aborted);
        return;
      }
      const fold = foldQuietRun({
        routine,
        checked: run.nothingNew,
        items,
        startId: start.id,
        chat: store.items.recent(conversationId, items.length + TAIL_ITEMS),
        at: Date.now(),
      });
      store.items.remove(conversationId, fold.remove);
      chat.post({ ...fold.line, conversationId, botId: routine.botId });
      hold.release(false);
    },
  };
}

/** The tools a bot has only while one of its routines runs. */
export function createRoutineTools(
  { store }: Pick<Services, "store">,
  run: RoutineRun | undefined
): ToolSet {
  if (!run) {
    return {};
  }
  return {
    nothing_to_report: tool({
      description:
        "End this routine run without a message because nothing is new or worth the human's attention. They aren't notified; the chat shows one faint line. Call it instead of writing a message, and save your notes first.",
      inputSchema: z.object({
        checked: z
          .string()
          .describe(
            'What you checked, in a few words, e.g. "CI on main" or "open pull requests"'
          ),
      }),
      execute: ({ checked }) => {
        run.nothingNew = checked;
        return "Noted. End your turn now without writing anything.";
      },
    }),
    save_routine_state: tool({
      description: `Replace this routine's notes for its next run: what you need to tell what's new next time, such as the last CI run id you saw or the pull requests you reviewed and at which commit. Keep ids and short facts only, under ${ROUTINE_STATE_LIMIT} characters, and drop what no longer matters (closed pull requests, fixed failures).`,
      inputSchema: z.object({ state: z.string() }),
      execute: ({ state }) => {
        const notes = state.trim();
        if (notes.length > ROUTINE_STATE_LIMIT) {
          return `That's ${notes.length} characters; keep it under ${ROUTINE_STATE_LIMIT}. Save only ids and short facts, then try again.`;
        }
        const latest = store.routines.get(run.routine.id);
        if (!latest) {
          return "This routine was deleted, so there's nothing to save to.";
        }
        store.routines.put({ ...latest, state: notes || undefined });
        return "Saved for next time.";
      },
    }),
  };
}
