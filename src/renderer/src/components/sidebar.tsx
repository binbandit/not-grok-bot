import {
  ChevronRight,
  CircleDot,
  FileDown,
  FolderGit2,
  FolderOpen,
  MessageCircle,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { PausedBanner } from "@/components/always-on";
import { confirmDialog } from "@/components/dialog";
import { BotAvatar, GroupAvatar } from "@/components/mark";
import type { MenuEntry } from "@/components/menu";
import { openMenu } from "@/components/menu";
import { replaceable, Slot } from "@/components/mod-ui";
import { ProjectTasks, useTaskSummary } from "@/components/project-tasks";
import { Chip, cx, IconButton } from "@/components/ui";
import { UserPhoto } from "@/components/user-photo";
import { api } from "@/lib/bridge";
import type { ProjectChats } from "@/lib/chat-order";
import { isCompact, sidebarChats } from "@/lib/chat-order";
import { listTime, startOfDay } from "@/lib/format";
import { actions, findBot, useStore } from "@/lib/store";
import { modConversation } from "@/shared/mod-views";
import { stageLabel } from "@/shared/policy";
import type { Bot, Conversation, Project, SearchResult } from "@/shared/types";

/** A pinned chat's mark, big enough to spot at a glance, three to a row. */
const PIN_SIZE = 60;

export function conversationTitle(conversation: Conversation, bots: Bot[]) {
  if (conversation.name) {
    return conversation.name;
  }
  return conversation.botIds
    .map((id) => findBot(bots, id)?.name ?? "Bot")
    .join(", ");
}

/**
 * Whether a chat's row shows the same as before. Every change to any chat
 * brings them all anew, so rows compare what they show instead of the object.
 */
const sameChat = (before: Conversation, after: Conversation) =>
  before.id === after.id &&
  before.kind === after.kind &&
  before.name === after.name &&
  before.pinned === after.pinned &&
  before.unread === after.unread &&
  before.preview === after.preview &&
  before.updatedAt === after.updatedAt &&
  before.botIds.length === after.botIds.length &&
  before.botIds.every((id, i) => id === after.botIds[i]);

/** Saves a chat as Markdown. Success is the file landing where it was saved; only a failure needs saying. */
export async function exportChat(conversationId: string) {
  const result = await api.exportChat(conversationId);
  if (result && "error" in result) {
    await confirmDialog({
      title: "Couldn't export the chat",
      message: result.error,
      cancellable: false,
    });
  }
}

/** A task bot's chip shows where its work stands instead of a job title. */
const chipFor = (bot: Bot, project: Project | undefined) => {
  if (!bot.task) {
    // Chiefs and teammates sit under their repo's header, named for their job, so a chip would only repeat it.
    return bot.projectId ? "" : bot.role;
  }
  return stageLabel(bot.task, project);
};

/**
 * A chat's right-click menu, the same in the list and in the pins. Task bots
 * come and go with their task, so they aren't pinned.
 */
function openChatMenu(
  event: React.MouseEvent,
  conversation: Conversation,
  title: string,
  pinnable: boolean
) {
  const pin: MenuEntry[] = pinnable
    ? [
        {
          label: conversation.pinned ? "Unpin" : "Pin",
          icon: conversation.pinned ? <PinOff size={15} /> : <Pin size={15} />,
          onSelect: () =>
            void api.updateConversation(conversation.id, {
              pinned: !conversation.pinned,
            }),
        },
      ]
    : [];
  openMenu(event, [
    ...pin,
    {
      label: conversation.unread ? "Mark as read" : "Mark as unread",
      icon: conversation.unread ? (
        <MessageCircle size={15} />
      ) : (
        <CircleDot size={15} />
      ),
      onSelect: () =>
        void api.updateConversation(conversation.id, {
          unread: !conversation.unread,
        }),
    },
    {
      label: "Export chat…",
      icon: <FileDown size={15} />,
      onSelect: () => void exportChat(conversation.id),
    },
    { separator: true },
    {
      label:
        conversation.kind === "group" ? "Delete group" : "Clear conversation",
      icon: <Trash2 size={15} />,
      danger: true,
      onSelect: async () => {
        const group = conversation.kind === "group";
        const confirmed = await confirmDialog({
          title: group ? "Delete Conversation?" : "Clear Conversation?",
          message: group
            ? `The group "${title}" and its messages will be deleted.`
            : `Your messages with ${title} will be deleted. The bot stays on your team.`,
          confirmLabel: group ? "Delete" : "Clear",
          danger: true,
        });
        if (confirmed) {
          await api.deleteConversation(conversation.id);
        }
      },
    },
  ]);
}

type RowProps = {
  conversation: Conversation;
  selected: boolean;
  /** Task bots sit indented under their chief. */
  nested?: boolean;
  /** The day it is, so a time becomes "Yesterday" overnight. */
  today: number;
};

function BuiltInConversationRow({
  conversation,
  selected,
  nested = false,
}: RowProps) {
  const bots = useStore((state) => state.bots);
  const working = useStore(
    (state) => (state.working[conversation.id]?.length ?? 0) > 0
  );
  const members = conversation.botIds.flatMap((id) => findBot(bots, id) ?? []);
  const [first] = members;
  const title = conversationTitle(conversation, bots);
  const project = useStore((state) =>
    state.projects.find(({ id }) => id === first?.projectId)
  );
  const chip =
    conversation.kind === "direct" && first ? chipFor(first, project) : "";

  const menu = (event: React.MouseEvent) =>
    openChatMenu(event, conversation, title, !first?.task);

  return (
    <button
      aria-current={selected || undefined}
      className={cx(
        "mark-host relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition",
        nested && "py-2 pl-8",
        selected ? "bg-surface" : "hover:bg-surface/60"
      )}
      data-conversation={conversation.id}
      onClick={() => void actions.select(conversation.id)}
      onContextMenu={menu}
      type="button"
    >
      {conversation.unread ? (
        <span className="bg-link absolute top-1/2 left-0.5 size-2 -translate-y-1/2 rounded-full" />
      ) : null}
      {conversation.kind === "group" ? (
        <GroupAvatar
          active={working}
          members={members}
          react={selected}
          size={40}
        />
      ) : (
        first && (
          <BotAvatar
            active={working}
            mark={first.mark}
            react={selected}
            size={nested ? 30 : 40}
          />
        )
      )}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          {/*
           * One line of the name (14px at 1.5). A job title shows only with
           * room to read it: when the name leaves it less than 72px it wraps
           * onto the clipped second line, rather than shrinking to "Hel…".
           */}
          <span className="flex h-[21px] min-w-0 flex-1 flex-wrap items-center gap-x-1.5 overflow-hidden">
            <span
              className={cx(
                "min-w-0 truncate text-[14px]",
                conversation.unread ? "font-semibold" : "font-medium"
              )}
            >
              {title}
            </span>
            {chip && !first?.task ? (
              <span className="flex min-w-0 flex-[1_0_72px]">
                <Chip>{chip}</Chip>
              </span>
            ) : null}
          </span>
          {/* A task bot's stage always shows. */}
          {chip && first?.task ? (
            <Chip className="shrink-0">{chip}</Chip>
          ) : null}
          {nested ? null : (
            <span className="text-fg-3 shrink-0 pl-1 text-[11.5px]">
              {listTime(conversation.updatedAt)}
            </span>
          )}
        </span>
        <span className="text-fg-2 mt-0.5 block truncate text-[12.5px]">
          {working ? (
            <span className="text-fg-3">Working…</span>
          ) : (
            conversation.preview || " "
          )}
        </span>
      </span>
    </button>
  );
}

/** A row only renders again when what it shows changed: there are dozens, and chats change all the time. */
const ConversationRow = memo(
  replaceable(
    "sidebar.row",
    BuiltInConversationRow,
    ({ conversation, selected }, { bots }) => ({
      conversation: modConversation(conversation, bots),
      selected,
    })
  ),
  (before, after) =>
    sameChat(before.conversation, after.conversation) &&
    before.selected === after.selected &&
    before.nested === after.nested &&
    before.today === after.today
);

/** A pinned chat: a big mark with its name underneath, in a row of three at the top. */
function BuiltInPinnedChat({
  conversation,
  selected,
}: {
  conversation: Conversation;
  selected: boolean;
}) {
  const bots = useStore((state) => state.bots);
  const working = useStore(
    (state) => (state.working[conversation.id]?.length ?? 0) > 0
  );
  const members = conversation.botIds.flatMap((id) => findBot(bots, id) ?? []);
  const [first] = members;
  const title = conversationTitle(conversation, bots);

  return (
    <button
      aria-current={selected || undefined}
      className={cx(
        "mark-host flex min-w-0 flex-col items-center gap-2 rounded-2xl px-1.5 pt-3 pb-2.5 transition",
        selected ? "bg-surface" : "hover:bg-surface/60"
      )}
      data-conversation={conversation.id}
      onClick={() => void actions.select(conversation.id)}
      onContextMenu={(event) =>
        openChatMenu(event, conversation, title, !first?.task)
      }
      type="button"
    >
      <span className="relative">
        {/* Unread shows beside the mark, as in Messages, so the name stays centered. */}
        {conversation.unread ? (
          <span className="bg-link absolute top-1 -left-3.5 size-2.5 rounded-full" />
        ) : null}
        {conversation.kind === "group" ? (
          <GroupAvatar
            active={working}
            members={members}
            react={selected}
            size={PIN_SIZE}
          />
        ) : (
          first && (
            <BotAvatar
              active={working}
              mark={first.mark}
              react={selected}
              size={PIN_SIZE}
            />
          )
        )}
      </span>
      <span className="line-clamp-2 w-full text-center text-[12.5px] leading-[1.3] break-words">
        {title}
      </span>
    </button>
  );
}

const PinnedChat = memo(
  replaceable(
    "sidebar.pin",
    BuiltInPinnedChat,
    ({ conversation, selected }, { bots }) => ({
      conversation: modConversation(conversation, bots),
      selected,
    })
  ),
  (before, after) =>
    sameChat(before.conversation, after.conversation) &&
    before.selected === after.selected
);

const KIND_LABEL: Record<SearchResult["kind"], string> = {
  group: "Group",
  agent: "Agent",
  message: "Message",
};

function SearchPanel() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const bots = useStore((state) => state.bots);
  const conversations = useStore((state) => state.conversations);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void api.search(query).then((found) => live && setResults(found));
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  const avatarFor = (result: SearchResult) => {
    // A bot's message shows that bot; everything else shows the chat it's in.
    const author =
      result.kind === "message" && result.botId
        ? bots.find((bot) => bot.id === result.botId)
        : undefined;
    if (author) {
      return <BotAvatar mark={author.mark} size={34} />;
    }
    const conversation = conversations.find(
      (candidate) => candidate.id === result.conversationId
    );
    const members =
      conversation?.botIds.flatMap(
        (id) => bots.find((bot) => bot.id === id) ?? []
      ) ?? [];
    if (conversation?.kind === "group") {
      return <GroupAvatar members={members} size={34} />;
    }
    return members[0] ? <BotAvatar mark={members[0].mark} size={34} /> : null;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 pb-2">
        <div className="bg-surface flex h-9 flex-1 items-center gap-2 rounded-full px-3">
          <Search className="text-fg-3" size={15} />
          <input
            autoFocus
            className="selectable placeholder:text-fg-3 h-full flex-1 bg-transparent text-[13.5px] outline-none"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) =>
              event.key === "Escape" && actions.setSearching(false)
            }
            placeholder="Search bots, groups and messages"
            value={query}
          />
        </div>
        <IconButton
          label="Close search"
          onClick={() => actions.setSearching(false)}
        >
          <X size={16} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {query && results.length === 0 && (
          <p className="text-fg-3 px-3 py-6 text-center text-[13px]">
            No results
          </p>
        )}
        {results.map((result) => (
          <button
            className="hover:bg-surface flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left"
            key={`${result.kind}-${"itemId" in result ? result.itemId : result.conversationId}`}
            onClick={() => void actions.select(result.conversationId)}
            type="button"
          >
            {avatarFor(result)}
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-[13.5px] font-medium">
                  {result.title}
                </span>
                <span className="text-fg-3 ml-auto shrink-0 text-[11.5px]">
                  {KIND_LABEL[result.kind]}
                </span>
              </span>
              <span className="text-fg-2 block truncate text-[12.5px]">
                {result.subtitle}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A repo: its chief, with the chief's task bots nested underneath, then its teammates. */
function ProjectSection({
  chats,
  selectedId,
  today,
}: {
  chats: ProjectChats;
  selectedId: string | null;
  today: number;
}) {
  const { project, chief } = chats;
  // Folding lives in the store: ⌘1 to ⌘9 skip chats that are out of sight.
  const open = useStore(
    (state) => !state.collapsedProjects.includes(project.id)
  );
  // "2 working · 1 ready": where the project's task bots stand, unless the summary row says it.
  const { summary } = useTaskSummary(project);
  const showsSummary = !(open && isCompact(chats));

  const menu = (event: React.MouseEvent) =>
    openMenu(event, [
      {
        label: "Show in Finder",
        icon: <FolderOpen size={15} />,
        onSelect: () => void api.revealInFinder(project.repoPath),
      },
      { separator: true },
      {
        label: "Remove project",
        icon: <Trash2 size={15} />,
        danger: true,
        onSelect: async () => {
          const confirmed = await confirmDialog({
            title: `Remove ${project.name}?`,
            message:
              "Its chief goes, and its task bots are discarded along with their worktrees and branches. The repo itself is untouched.",
            confirmLabel: "Remove",
            danger: true,
          });
          if (confirmed) {
            await api.removeProject(project.id);
          }
        },
      },
    ]);

  return (
    <section className="mb-1">
      <button
        className="text-fg-2 hover:text-fg flex h-8 w-full items-center gap-1.5 px-3 text-[12px] font-medium"
        onClick={() => actions.toggleProject(project.id)}
        onContextMenu={menu}
        title={project.repoPath}
        type="button"
      >
        <ChevronRight
          className={cx("transition", open && "rotate-90")}
          size={13}
        />
        <FolderGit2 size={14} />
        <span className="truncate">{project.name}</span>
        {summary && showsSummary ? (
          <span className="text-fg-3 ml-auto truncate pl-2">{summary}</span>
        ) : null}
      </button>
      {open ? (
        <>
          {chief ? (
            <ConversationRow
              conversation={chief}
              selected={chief.id === selectedId}
              today={today}
            />
          ) : null}
          <ProjectTasks
            chats={chats}
            renderRow={(conversation) => (
              <ConversationRow
                conversation={conversation}
                key={conversation.id}
                nested
                selected={conversation.id === selectedId}
                today={today}
              />
            )}
          />
          {chats.teammates.map((conversation) => (
            <ConversationRow
              conversation={conversation}
              key={conversation.id}
              selected={conversation.id === selectedId}
              today={today}
            />
          ))}
        </>
      ) : null}
    </section>
  );
}

export function Sidebar() {
  const conversations = useStore((state) => state.conversations);
  const bots = useStore((state) => state.bots);
  const projects = useStore((state) => state.projects);
  const selectedId = useStore((state) => state.selectedId);
  const searching = useStore((state) => state.searching);
  const userName = useStore((state) => state.settings.userName);

  const lists = useMemo(
    () => sidebarChats({ conversations, bots, projects }),
    [conversations, bots, projects]
  );
  const today = startOfDay(Date.now());

  return (
    <aside className="border-line bg-sidebar flex h-full w-[318px] shrink-0 flex-col border-r">
      {/* The traffic lights sit at the left; the header's own buttons stay right, like Messages. */}
      <header className="drag flex h-[54px] shrink-0 items-center gap-1 pr-3 pl-[86px]">
        <div className="flex-1" />
        <IconButton
          label="Search (⌘F)"
          onClick={() => actions.setSearching(true)}
        >
          <Search size={17} />
        </IconButton>
        <IconButton
          label="New chat (⌘N)"
          onClick={() => actions.openModal({ kind: "new-chat" })}
        >
          <Plus size={19} />
        </IconButton>
      </header>
      <PausedBanner />
      <Slot name="sidebar.top" props={() => ({})} wrap="shrink-0 px-2 pb-2" />
      {searching ? (
        <SearchPanel />
      ) : (
        <nav className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3">
          {lists.pinned.length > 0 ? (
            <div className="grid grid-cols-3 gap-1 pb-2" data-testid="pins">
              {lists.pinned.map((conversation) => (
                <PinnedChat
                  conversation={conversation}
                  key={conversation.id}
                  selected={conversation.id === selectedId}
                />
              ))}
            </div>
          ) : null}
          {lists.pinned.length === 0 &&
          lists.chats.length === 0 &&
          projects.length === 0 ? (
            <div className="text-fg-3 px-6 py-16 text-center text-[13px]">
              No conversations yet.
              <br />
              Press + to add a bot.
            </div>
          ) : null}
          {lists.projects.map((chats) => (
            <ProjectSection
              chats={chats}
              key={chats.project.id}
              selectedId={selectedId}
              today={today}
            />
          ))}
          {projects.length > 0 && lists.chats.length > 0 ? (
            <div className="text-fg-2 flex h-8 items-center px-3 text-[12px] font-medium">
              Chats
            </div>
          ) : null}
          {lists.chats.map((conversation) => (
            <ConversationRow
              conversation={conversation}
              key={conversation.id}
              selected={conversation.id === selectedId}
              today={today}
            />
          ))}
        </nav>
      )}
      <Slot
        name="sidebar.bottom"
        props={() => ({})}
        wrap="shrink-0 px-2 pb-2"
      />
      <footer className="border-line shrink-0 border-t px-2 py-2">
        <button
          aria-label="Settings"
          className="hover:bg-surface/60 flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition"
          onClick={() =>
            actions.openModal({ kind: "settings", tab: "general" })
          }
          title="Settings (⌘,)"
          type="button"
        >
          <UserPhoto />
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
            {userName || "You"}
          </span>
          <Settings className="text-fg-3" size={16} />
        </button>
      </footer>
    </aside>
  );
}
