import { randomUUID } from "node:crypto";
import type { Bot, Mark, MarkColor, MarkShape } from "@/shared/types";
import { MARK_COLORS, MARK_SHAPES } from "@/shared/types";
import type { Store } from "@/store";
import { directConversationId } from "@/store";

// Creating and removing a bot touches several collections; these keep them consistent.

const pick = <T>(options: readonly T[], fallback: T) =>
  options[Math.floor(Math.random() * options.length)] ?? fallback;

/** A mark in a color nobody on the team has yet, when one is left. */
export function freshMark(store: Store, shape?: MarkShape): Mark {
  const colors = Object.keys(MARK_COLORS) as MarkColor[];
  const used = new Set(store.bots.all().map((bot) => bot.mark.color));
  const unused = colors.filter((color) => !used.has(color));
  return {
    color: pick(unused.length > 0 ? unused : colors, "green"),
    shape: shape ?? pick(MARK_SHAPES, "circle"),
  };
}

/** Adds a bot along with its direct chat. */
export function addBot(
  store: Store,
  draft: Omit<Bot, "id" | "createdAt" | "connectorIds">
) {
  const bot: Bot = {
    ...draft,
    id: randomUUID(),
    connectorIds: [],
    createdAt: Date.now(),
  };
  store.bots.put(bot);
  const conversation = store.conversations.put({
    id: directConversationId(bot.id),
    kind: "direct",
    name: null,
    botIds: [bot.id],
    pinned: false,
    unread: false,
    preview: bot.role,
    updatedAt: Date.now(),
  });
  return { bot, conversation };
}

/** Removes a bot, its chat, routines and memory, and takes it out of groups. Files stay. */
export function removeBot(store: Store, id: string) {
  const bot = store.bots.get(id);
  if (bot) {
    // Messages it left in other chats (a task bot's reports to its chief) keep its name and mark.
    store.formerBots.put({ id, name: bot.name, mark: bot.mark });
  }
  store.bots.delete(id);
  store.items.deleteConversation(directConversationId(id));
  store.conversations.delete(directConversationId(id));
  for (const routine of store.routines
    .all()
    .filter((candidate) => candidate.botId === id)) {
    store.routines.delete(routine.id);
  }
  for (const memory of store.memories
    .all()
    .filter((candidate) => candidate.botId === id)) {
    store.memories.delete(memory.id);
  }
  for (const group of store.conversations
    .all()
    .filter((candidate) => candidate.botIds.includes(id))) {
    const botIds = group.botIds.filter((botId) => botId !== id);
    if (botIds.length === 0) {
      store.items.deleteConversation(group.id);
      store.conversations.delete(group.id);
    } else {
      store.conversations.put({ ...group, botIds });
    }
  }
}
