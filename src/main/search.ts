import { plainText } from "@/shared/plain-text";
import type { Conversation, Item, SearchResult } from "@/shared/types";
import type { Store } from "@/store";
import { directConversationId } from "@/store";

// Sidebar search across groups, bots and messages.

const SNIPPET_CHARS = 64;
const WHITESPACE_RUN = /\s+/gu;

/** "…you've got no research flag, @Design t…" around the first match. */
export function snippet(text: string, query: string) {
  const flat = plainText(text).replace(WHITESPACE_RUN, " ");
  const at = flat.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, at - 24);
  const piece = flat.slice(start, start + SNIPPET_CHARS);
  return `${start > 0 ? "…" : ""}${piece}${start + SNIPPET_CHARS < flat.length ? "…" : ""}`;
}

/** A chat's name: a group's own, or its bots' names. */
export const titleOf = (store: Store, conversation: Conversation) =>
  conversation.name ??
  conversation.botIds.map((id) => store.bots.get(id)?.name ?? "Bot").join(", ");

/** Who wrote a message and where: "You to X", "X to you", or "X in Y" for groups and relayed messages. */
function messageTitle(
  store: Store,
  conversation: Conversation,
  item: Extract<Item, { kind: "user" | "bot" }>
) {
  const where = titleOf(store, conversation);
  if (item.kind === "user") {
    return conversation.kind === "group"
      ? `You in ${where}`
      : `You to ${where}`;
  }
  const author =
    (store.bots.get(item.botId) ?? store.formerBots.get(item.botId))?.name ??
    "A bot";
  const ownChat =
    conversation.kind === "direct" && conversation.botIds[0] === item.botId;
  return ownChat ? `${author} to you` : `${author} in ${where}`;
}

export function search(store: Store, query: string): SearchResult[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [];
  }
  const groups: SearchResult[] = store.conversations
    .all()
    .filter(
      (conversation) =>
        conversation.kind === "group" &&
        titleOf(store, conversation).toLowerCase().includes(needle)
    )
    .map((conversation) => ({
      kind: "group",
      conversationId: conversation.id,
      title: titleOf(store, conversation),
      subtitle: "Group chat",
    }));

  const agents: SearchResult[] = store.bots
    .all()
    .filter((bot) => `${bot.name} ${bot.role}`.toLowerCase().includes(needle))
    .map((bot) => ({
      kind: "agent",
      conversationId: directConversationId(bot.id),
      botId: bot.id,
      title: bot.name,
      subtitle: bot.role,
    }));

  const messages = store.items
    .search(needle)
    .flatMap((item): SearchResult[] => {
      const conversation = store.conversations.get(item.conversationId);
      if (!(conversation && (item.kind === "user" || item.kind === "bot"))) {
        return [];
      }
      return [
        {
          kind: "message",
          conversationId: conversation.id,
          itemId: item.id,
          botId: item.kind === "bot" ? item.botId : undefined,
          title: messageTitle(store, conversation, item),
          subtitle: snippet(item.text, needle),
        },
      ];
    });

  return [...groups, ...agents, ...messages];
}
