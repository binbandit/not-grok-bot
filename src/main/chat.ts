import { randomUUID } from "node:crypto";
import { plainText } from "@/shared/plain-text";
import type { Item } from "@/shared/types";
import type { Store } from "@/store";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;
export type NewItem = DistributiveOmit<Item, "id" | "createdAt">;

type Hooks = {
  /** True when the human has this conversation open in a focused window. */
  isViewing: (conversationId: string) => boolean;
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

export function createChat(store: Store, hooks: Hooks) {
  function touch(item: Item) {
    const conversation = store.conversations.get(item.conversationId);
    const preview = previewOf(item);
    if (!conversation || preview === null) {
      return;
    }
    const attention =
      item.kind !== "user" &&
      wantsAttention(item) &&
      !hooks.isViewing(item.conversationId);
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
    post<T extends NewItem>(item: T): T & Pick<Item, "id" | "createdAt"> {
      const full = { ...item, id: randomUUID(), createdAt: Date.now() };
      store.items.put(full as Item);
      touch(full as Item);
      return full;
    },

    /** Saves a changed item; pass `quiet` for streaming updates that shouldn't hit disk. */
    update(item: Item, options: { quiet?: boolean } = {}) {
      if (options.quiet) {
        store.items.broadcast(item);
        return;
      }
      store.items.put(item);
      touch(item);
    },
  };
}

export type Chat = ReturnType<typeof createChat>;
