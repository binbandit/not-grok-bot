import type { ModBot, ModConversation, ModMessage } from "@/shared/ngb";
import type { Bot, Conversation, Item, Project } from "@/shared/types";

// How mods see the team, in main.js and ui.js alike: small, stable shapes
// instead of the store's own documents, so the app can change those without
// breaking mods. Assigning to the declared types keeps both sides in step.

export const modBot = (bot: Bot, projects: readonly Project[]): ModBot => ({
  id: bot.id,
  name: bot.name,
  role: bot.role,
  mark: { ...bot.mark },
  project:
    projects.find((project) => project.id === bot.projectId)?.name ?? null,
  task: bot.task
    ? {
        description: bot.task.description,
        branch: bot.task.branch,
        status: bot.task.status,
        prUrl: bot.task.prUrl,
      }
    : null,
});

/** Named like the sidebar names it: the group's name, else its members'. */
export const modConversation = (
  conversation: Conversation,
  bots: readonly Bot[]
): ModConversation => ({
  id: conversation.id,
  kind: conversation.kind,
  name:
    conversation.name ??
    conversation.botIds
      .map((id) => bots.find((bot) => bot.id === id)?.name ?? "Bot")
      .join(", "),
  botIds: [...conversation.botIds],
  unread: conversation.unread,
  pinned: conversation.pinned,
  preview: conversation.preview,
  updatedAt: conversation.updatedAt,
});

function messageText(item: Item): string {
  switch (item.kind) {
    case "user":
    case "bot":
    case "thoughts":
    case "event":
    case "error":
      return item.text;
    case "file":
      return item.file.name;
    case "choice":
      return item.question;
    case "approval":
      return `${item.title}: ${item.detail}`;
    case "takeover":
      return item.reason;
  }
}

export const modMessage = (item: Item): ModMessage => ({
  id: item.id,
  conversationId: item.conversationId,
  kind: item.kind,
  botId: "botId" in item ? item.botId : null,
  text: messageText(item),
  streaming: "streaming" in item && item.streaming === true,
  createdAt: item.createdAt,
  reactions: (item.reactions ?? []).map((reaction) => ({
    emoji: reaction.emoji,
    botId: reaction.botId ?? null,
    at: reaction.at,
  })),
});

/** A bot by id, or by name in any case (what mods pass as `bot`). */
export function findBot(bots: readonly Bot[], ref: string): Bot | undefined {
  const name = ref.trim().toLowerCase();
  return (
    bots.find((bot) => bot.id === ref) ??
    bots.find((bot) => bot.name.toLowerCase() === name)
  );
}
