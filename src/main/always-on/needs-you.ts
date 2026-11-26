import type { Item } from "@/shared/types";

// Which chats are waiting on the human, for the menu bar: an approval or a
// takeover a bot is blocked on, or a question nobody has answered. Kept up to
// date from the items the store saves, so nothing has to scan every chat.

/** Something a bot is waiting on the human for. */
export type Ask = {
  itemId: string;
  conversationId: string;
  kind: "approval" | "takeover" | "question";
  /** What's asked, as the sidebar's preview words it. */
  text: string;
  at: number;
};

/** What an item still asks of the human, if anything. */
export function askOf(item: Item): Ask | null {
  const base = {
    itemId: item.id,
    conversationId: item.conversationId,
    at: item.createdAt,
  };
  switch (item.kind) {
    case "approval":
      return item.status === "pending"
        ? { ...base, kind: "approval", text: `Needs approval: ${item.title}` }
        : null;
    case "takeover":
      return item.status === "pending"
        ? { ...base, kind: "takeover", text: `Needs you: ${item.reason}` }
        : null;
    case "choice":
      return item.answer === null
        ? { ...base, kind: "question", text: item.question }
        : null;
    default:
      return null;
  }
}

/** One chat that needs the human, with its latest ask. */
export type WaitingChat = { conversationId: string; asks: number; latest: Ask };

export function createNeedsYou() {
  const asks = new Map<string, Ask>();

  const forget = (matches: (ask: Ask) => boolean) => {
    let changed = false;
    for (const [id, ask] of asks) {
      if (matches(ask)) {
        asks.delete(id);
        changed = true;
      }
    }
    return changed;
  };

  return {
    /**
     * Takes in items as the store saves them (oldest first) and the ids of
     * any taken out. Returns whether what's waiting changed.
     */
    observe(items: readonly Item[], removed: readonly string[] = []) {
      let changed = false;
      for (const id of removed) {
        changed = asks.delete(id) || changed;
      }
      for (const item of items) {
        if (item.kind === "user") {
          // Writing back moves the chat past its questions. Approvals and
          // takeovers still block their bot until they're settled.
          changed =
            forget(
              (waiting) =>
                waiting.kind === "question" &&
                waiting.conversationId === item.conversationId &&
                waiting.at <= item.createdAt
            ) || changed;
          continue;
        }
        const ask = askOf(item);
        const known = asks.get(item.id);
        if (ask) {
          changed = known?.text !== ask.text || changed;
          asks.set(item.id, ask);
        } else if (known) {
          asks.delete(item.id);
          changed = true;
        }
      }
      return changed;
    },

    /** Forgets what was asked in chats that are gone. */
    keepOnly(conversationIds: ReadonlySet<string>) {
      return forget((ask) => !conversationIds.has(ask.conversationId));
    },

    /** Every ask still waiting, for checking against the store. */
    asks: () => [...asks.values()],

    /** The chats that need the human, the most recently asked first. */
    chats(): WaitingChat[] {
      const byChat = new Map<string, WaitingChat>();
      for (const ask of asks.values()) {
        const chat = byChat.get(ask.conversationId);
        if (!chat) {
          byChat.set(ask.conversationId, {
            conversationId: ask.conversationId,
            asks: 1,
            latest: ask,
          });
          continue;
        }
        chat.asks += 1;
        if (ask.at > chat.latest.at) {
          chat.latest = ask;
        }
      }
      return [...byChat.values()].sort((a, b) => b.latest.at - a.latest.at);
    },
  };
}

export type NeedsYou = ReturnType<typeof createNeedsYou>;
