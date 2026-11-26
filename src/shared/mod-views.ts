import type { ModBot, ModConversation } from "@/shared/ngb";
import type { Bot, Conversation, Project } from "@/shared/types";

// How mods see the team: a small, stable shape instead of the store's own
// documents, so the app can change those without breaking mods.

export const modBot = (bot: Bot, projects: readonly Project[]): ModBot => ({
  id: bot.id,
  name: bot.name,
  role: bot.role,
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
});

/** A bot by id, or by name in any case (what mods pass as `bot`). */
export function findBot(bots: readonly Bot[], ref: string): Bot | undefined {
  const name = ref.trim().toLowerCase();
  return (
    bots.find((bot) => bot.id === ref) ??
    bots.find((bot) => bot.name.toLowerCase() === name)
  );
}
