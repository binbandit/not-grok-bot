import type { Conversation, Project, Snapshot } from "@/shared/types";

export type ProjectChats = {
  project: Project;
  chief: Conversation | null;
  tasks: Conversation[];
  /** Standing teammates with an ongoing job on the repo, such as a CI watcher. */
  teammates: Conversation[];
};

/** What the sidebar lists: pinned chats, each repo's chief, task bots and teammates, then every other chat. */
export type SidebarChats = {
  pinned: Conversation[];
  projects: ProjectChats[];
  chats: Conversation[];
};

/**
 * Groups chats the way the sidebar shows them. Pinned chats sit at the top in
 * the order they were pinned, out of their usual place; the rest go newest first.
 */
export function sidebarChats({
  conversations,
  bots,
  projects,
}: Pick<Snapshot, "conversations" | "bots" | "projects">): SidebarChats {
  const byId = new Map(
    conversations.filter((chat) => !chat.pinned).map((chat) => [chat.id, chat])
  );
  const direct = (botId: string) => byId.get(`dm:${botId}`);
  // Project bots live in their repo's section, so they're left out of the rest.
  const inProjects = new Set(
    bots.filter((bot) => bot.projectId).map((bot) => `dm:${bot.id}`)
  );
  return {
    pinned: conversations
      .filter((chat) => chat.pinned)
      .sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0)),
    projects: projects.map((project) => ({
      project,
      chief: direct(project.chiefBotId) ?? null,
      tasks: bots
        .filter((bot) => bot.projectId === project.id && bot.task)
        .flatMap((bot) => direct(bot.id) ?? []),
      teammates: bots
        .filter(
          (bot) =>
            bot.projectId === project.id &&
            !bot.task &&
            bot.id !== project.chiefBotId
        )
        .flatMap((bot) => direct(bot.id) ?? []),
    })),
    chats: [...byId.values()]
      .filter((chat) => !inProjects.has(chat.id))
      .sort((a, b) => b.updatedAt - a.updatedAt),
  };
}

/** Past this many task rows (bots and queued tasks), a project's tasks fold into a one-line summary. */
const COMPACT_AFTER = 4;

/** Whether a project's tasks show as a summary rather than a row each. */
export const isCompact = ({ project, tasks }: ProjectChats) =>
  tasks.length + (project.queue?.length ?? 0) > COMPACT_AFTER;

/**
 * The chats top to bottom, as ⌘1 to ⌘9 count them. A collapsed project's
 * chats are out of sight, so they're skipped, as are task bots folded into a
 * summary that isn't `expanded`.
 */
export function chatOrder(
  { pinned, projects, chats }: SidebarChats,
  collapsed: readonly string[],
  expanded: readonly string[] = []
): Conversation[] {
  return [
    ...pinned,
    ...projects.flatMap((project) => {
      if (collapsed.includes(project.project.id)) {
        return [];
      }
      const showsTasks =
        !isCompact(project) || expanded.includes(project.project.id);
      return [
        ...(project.chief ? [project.chief] : []),
        ...(showsTasks ? project.tasks : []),
        ...project.teammates,
      ];
    }),
    ...chats,
  ];
}

/**
 * The chat one step up (-1) or down (1) from the open one. With nothing open
 * (or the open chat out of sight) it starts from the top or bottom; past either
 * end there's nowhere to go.
 */
export function chatBeside(
  order: Conversation[],
  openId: string | null,
  step: 1 | -1
): string | null {
  const at = order.findIndex(({ id }) => id === openId);
  const next = at === -1 ? (step === 1 ? 0 : order.length - 1) : at + step;
  return order[next]?.id ?? null;
}
