import type { Events } from "@/shared/api";
import { modBot, modConversation } from "@/shared/mod-views";
import type { ModEvents } from "@/shared/ngb";
import type { Bot } from "@/shared/types";
import type { Store } from "@/store";

// Mod events are read off what main already tells the window: chat items as
// they're saved, bots as they change, and who is working where. So the runner,
// chat and projects don't need to know mods exist.

export type Deliver = <E extends keyof ModEvents>(
  event: E,
  payload: ModEvents[E]
) => void;

type Observers = {
  [K in keyof Events]?: (payload: Events[K]) => void;
};

/** How many delivered message ids to remember, so a re-saved message (a reaction) isn't sent twice. */
const REMEMBERED_MESSAGES = 2000;
const TURN_ITEMS = 60;

/**
 * `startedAt` is when mods started: a message from before then (re-saved
 * because someone reacted to it, say) isn't news.
 */
export function createEventFeed(
  store: Store,
  deliver: Deliver,
  startedAt = Date.now()
) {
  const delivered = new Set<string>();
  // Task bots already waiting when mods start aren't news.
  const reviewing = new Set(
    store.bots
      .all()
      .filter((bot) => bot.task?.status === "review")
      .map((bot) => bot.id)
  );
  /** "<conversation> <bot>" → when that turn started. */
  const turns = new Map<string, number>();
  const turnKey = (conversationId: string, botId: string) =>
    `${conversationId} ${botId}`;

  const remember = (id: string) => {
    delivered.add(id);
    if (delivered.size > REMEMBERED_MESSAGES) {
      const [oldest] = delivered;
      if (oldest) {
        delivered.delete(oldest);
      }
    }
  };

  function turnEnded(conversationId: string, botId: string, since: number) {
    const bot = store.bots.get(botId);
    const conversation = store.conversations.get(conversationId);
    if (!(bot && conversation)) {
      return;
    }
    const reply = store.items
      .recent(conversationId, TURN_ITEMS)
      .flatMap((item) =>
        item.kind === "bot" &&
        item.botId === botId &&
        item.createdAt >= since &&
        !item.streaming
          ? [item.text]
          : []
      )
      .join("\n\n");
    deliver("turn-end", {
      bot: modBot(bot, store.projects.all()),
      conversation: modConversation(conversation, store.bots.all()),
      reply,
    });
  }

  function tasksChanged(bots: Bot[]) {
    const ready = bots.filter((bot) => bot.task?.status === "review");
    for (const bot of ready) {
      if (bot.task && !reviewing.has(bot.id)) {
        deliver("task-ready", {
          bot: modBot(bot, store.projects.all()),
          project: store.projects.get(bot.projectId ?? "")?.name ?? "",
          branch: bot.task.branch,
          prUrl: bot.task.prUrl,
        });
      }
    }
    // A task sent back to work is news again the next time it's ready.
    reviewing.clear();
    for (const bot of ready) {
      reviewing.add(bot.id);
    }
  }

  /** A bot leaving a chat's working list has finished its turn there. */
  function workingChanged(working: Record<string, string[]>) {
    const current = new Set(
      Object.entries(working).flatMap(([conversationId, botIds]) =>
        botIds.map((botId) => turnKey(conversationId, botId))
      )
    );
    for (const [key, since] of turns) {
      if (!current.has(key)) {
        turns.delete(key);
        const [conversationId = "", botId = ""] = key.split(" ");
        turnEnded(conversationId, botId, since);
      }
    }
    for (const key of current) {
      if (!turns.has(key)) {
        turns.set(key, Date.now());
      }
    }
  }

  const observers: Observers = {
    items: ({ conversationId, upserts }) => {
      for (const item of upserts) {
        const finished =
          item.kind === "user" || (item.kind === "bot" && !item.streaming);
        if (!finished || delivered.has(item.id) || item.createdAt < startedAt) {
          continue;
        }
        const conversation = store.conversations.get(conversationId);
        if (!conversation) {
          continue;
        }
        remember(item.id);
        const author = item.kind === "bot" ? store.bots.get(item.botId) : null;
        deliver("message", {
          conversation: modConversation(conversation, store.bots.all()),
          from: author ? modBot(author, store.projects.all()) : null,
          text: item.text,
        });
      }
    },
    snapshot: ({ bots, working }) => {
      if (bots) {
        tasksChanged(bots);
      }
      if (working) {
        workingChanged(working);
      }
    },
  };

  /** Hand it everything main emits to the window. */
  return <K extends keyof Events>(event: K, payload: Events[K]) => {
    observers[event]?.(payload);
  };
}
