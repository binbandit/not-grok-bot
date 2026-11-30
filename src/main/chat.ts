import { randomUUID } from "node:crypto";
import { plainText } from "@/shared/plain-text";
import { canReact, withReaction } from "@/shared/reactions";
import type { Item } from "@/shared/types";
import type { Store } from "@/store";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;
export type NewItem = DistributiveOmit<Item, "id" | "createdAt">;

type Hooks = {
  /** True when the human has this conversation open in a focused window. */
  isViewing: (conversationId: string) => boolean;
  /** True for a reply someone outside the app is waiting to read (an `ngb ask`), so it needn't flag the chat. */
  isAwaited?: (item: Item) => boolean;
  notify: (conversationId: string, title: string, body: string) => void;
};

/** The line shown under a conversation in the sidebar, or null to keep the current one. */
function previewOf(item: Item): string | null {
  switch (item.kind) {
    case "user":
      return (
        plainText(item.text) ||
        (item.attachments.length > 0
          ? `Sent ${item.attachments.map((file) => file.name).join(", ")}`
          : "")
      );
    case "bot":
      return item.streaming ? null : plainText(item.text);
    case "file":
      return `Sent ${item.file.name}`;
    case "choice":
      return item.question;
    case "approval":
      return item.status === "pending" ? `Needs approval: ${item.title}` : null;
    case "takeover":
      return item.status === "pending" ? `Needs you: ${item.reason}` : null;
    case "thoughts":
    case "event":
    case "error":
      return null;
  }
}

/** Items that deserve the human's attention when they are looking elsewhere. */
const wantsAttention = (item: Item) =>
  (item.kind === "bot" && !item.streaming) ||
  item.kind === "file" ||
  item.kind === "choice" ||
  (item.kind === "approval" && item.status === "pending") ||
  (item.kind === "takeover" && item.status === "pending");

/** Items that need the human now, even from a bot whose posts are held back. */
const needsHumanNow = (item: Item) =>
  item.kind === "choice" ||
  (item.kind === "approval" && item.status === "pending") ||
  (item.kind === "takeover" && item.status === "pending");

const holdKey = (conversationId: string, botId: string) =>
  `${conversationId}\n${botId}`;

export function createChat(store: Store, hooks: Hooks) {
  /**
   * Bots whose posts in a chat are held back from unread, previews and
   * notifications: everything they posted, and what went through anyway
   * because it needed the human.
   */
  const holds = new Map<string, { ids: string[]; surfaced: Set<string> }>();

  /** `silent` updates the preview without marking the chat unread or notifying. */
  function touch(item: Item, silent = false) {
    const held =
      "botId" in item && item.botId
        ? holds.get(holdKey(item.conversationId, item.botId))
        : undefined;
    if (held) {
      if (!held.ids.includes(item.id)) {
        held.ids.push(item.id);
      }
      if (!needsHumanNow(item)) {
        return;
      }
      held.surfaced.add(item.id);
    }
    const conversation = store.conversations.get(item.conversationId);
    const preview = previewOf(item);
    if (!conversation || preview === null) {
      return;
    }
    const attention =
      !silent &&
      item.kind !== "user" &&
      wantsAttention(item) &&
      !hooks.isViewing(item.conversationId) &&
      !hooks.isAwaited?.(item);
    store.conversations.put({
      ...conversation,
      preview: preview.slice(0, 200),
      updatedAt: item.createdAt,
      unread: conversation.unread || attention,
    });
    if (attention && "botId" in item && item.botId) {
      const bot = store.bots.get(item.botId);
      const name =
        conversation.kind === "group"
          ? (conversation.name ?? "Group")
          : (bot?.name ?? "Not Grok Bot");
      hooks.notify(
        item.conversationId,
        name,
        `${conversation.kind === "group" && bot ? `${bot.name}: ` : ""}${preview}`
      );
    }
  }

  return {
    /**
     * Adds an item. A `silent` one (work between bots, not meant for the
     * human) shows up without marking the chat unread or notifying.
     */
    post<T extends NewItem>(
      item: T,
      options: { silent?: boolean } = {}
    ): T & Pick<Item, "id" | "createdAt"> {
      const full = { ...item, id: randomUUID(), createdAt: Date.now() };
      store.items.put(full as Item);
      touch(full as Item, options.silent);
      return full;
    },

    /**
     * Holds back what a bot posts in one chat (approvals and questions aside)
     * from marking it unread, changing its preview or notifying. A routine run
     * holds its bot's posts until it knows whether it found anything: `release`
     * with `speak` then lets its last message through as if just posted,
     * unless that's a question or approval the human already heard about.
     */
    hold(conversationId: string, botId: string) {
      const key = holdKey(conversationId, botId);
      const held = { ids: [] as string[], surfaced: new Set<string>() };
      holds.set(key, held);
      return {
        /** Everything the bot posted here while held, oldest first. */
        ids: () => [...held.ids],
        release(speak: boolean) {
          if (holds.get(key) === held) {
            holds.delete(key);
          }
          const last = speak
            ? held.ids
                .flatMap((id) => store.items.get(id) ?? [])
                .findLast(
                  (item) => wantsAttention(item) && previewOf(item) !== null
                )
            : undefined;
          if (last && !held.surfaced.has(last.id)) {
            touch(last);
          }
        },
      };
    },

    /**
     * Puts the human's reaction (or bot `botId`'s) on a message, replacing
     * theirs, or takes it off when `emoji` is null. Like a tapback it's
     * quiet: the chat isn't marked unread, its preview stays, nobody is
     * notified and no bot wakes. Returns the message, or nothing when it
     * can't take reactions.
     */
    react(itemId: string, change: { emoji: string | null; botId?: string }) {
      const item = store.items.get(itemId);
      if (!(item && canReact(item))) {
        return;
      }
      return store.items.put({
        ...item,
        reactions: withReaction(item.reactions, { ...change, at: Date.now() }),
      });
    },

    /** Saves a changed item; pass `quiet` for streaming updates that shouldn't hit disk. */
    update(item: Item, options: { quiet?: boolean; silent?: boolean } = {}) {
      if (options.quiet) {
        store.items.broadcast(item);
        return;
      }
      store.items.put(item);
      touch(item, options.silent);
    },
  };
}

export type Chat = ReturnType<typeof createChat>;
