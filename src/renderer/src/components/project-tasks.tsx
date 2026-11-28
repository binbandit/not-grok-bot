import { ChevronRight, CircleDashed } from "lucide-react";
import type { ReactNode } from "react";
import { GroupAvatar } from "@/components/mark";
import { Chip, cx } from "@/components/ui";
import type { ProjectChats } from "@/lib/chat-order";
import { isCompact } from "@/lib/chat-order";
import { actions, useStore, useTaskBots } from "@/lib/store";
import { countTasks, describeCounts } from "@/shared/policy";
import type { Conversation, Project, QueuedTask } from "@/shared/types";

// A project's task bots in the sidebar. A few get a row each; past that they
// fold into one line ("12 working · 3 ready · 2 queued") that opens on a
// click, so a big batch doesn't push every other chat off the screen.

/** The space after a count, kept from breaking ("5 blocked", never "5" then "blocked"). */
const COUNT_SPACE = /(?<=\d) /gu;

/** Queued tasks listed under the rows before the rest are just counted. */
const QUEUED_SHOWN = 5;

/** "3 working · 1 ready · 2 queued" for a project, and its task bots' marks. */
export function useTaskSummary(project: Project) {
  const bots = useTaskBots(project.id);
  const counts = countTasks(
    bots.flatMap((bot) => bot.task ?? []),
    project
  );
  return { bots, counts, summary: describeCounts(counts) };
}

/** "Queued", or "Couldn't start" while a task that failed to set up waits to be tried again. */
export function QueuedChip({ task }: { task: QueuedTask }) {
  return task.failed ? (
    <span className="bg-danger/12 text-danger inline-block h-[18px] shrink-0 rounded-md px-1.5 text-[11px] leading-[18px] font-medium">
      Couldn't start
    </span>
  ) : (
    <Chip className="shrink-0">Queued</Chip>
  );
}

function QueuedRows({ project }: { project: Project }) {
  const queue = project.queue ?? [];
  const hidden = queue.length - QUEUED_SHOWN;
  return (
    <>
      {queue.slice(0, QUEUED_SHOWN).map((task) => (
        <div
          className="text-fg-3 flex items-center gap-3 rounded-xl py-1.5 pr-3 pl-8"
          data-queued={task.id}
          key={task.id}
          title={
            task.failed ? `${task.title}\n${task.failed.error}` : task.title
          }
        >
          <span className="flex size-[30px] shrink-0 items-center justify-center">
            <CircleDashed size={18} />
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px]">
            {task.title}
          </span>
          <QueuedChip task={task} />
        </div>
      ))}
      {hidden > 0 ? (
        <div className="text-fg-3 py-1 pr-3 pl-[74px] text-[12px]">
          and {hidden} more queued
        </div>
      ) : null}
    </>
  );
}

export function ProjectTasks({
  chats,
  renderRow,
}: {
  chats: ProjectChats;
  /** How each task bot's chat row is drawn (the sidebar's own row). */
  renderRow: (conversation: Conversation) => ReactNode;
}) {
  const { project, tasks } = chats;
  const { bots, counts, summary } = useTaskSummary(project);
  const expanded = useStore((state) =>
    state.expandedTasks.includes(project.id)
  );
  const working = useStore((state) =>
    tasks.some((chat) => (state.working[chat.id]?.length ?? 0) > 0)
  );
  // Folded away, a task bot blocked on you would otherwise go unseen.
  const needYou = useStore(
    (state) => tasks.filter((chat) => state.waiting[chat.id]).length
  );
  if (!isCompact(chats)) {
    return (
      <>
        {tasks.map(renderRow)}
        <QueuedRows project={project} />
      </>
    );
  }
  return (
    <>
      <button
        aria-expanded={expanded}
        className="hover:bg-surface/60 flex w-full items-center gap-3 rounded-xl py-2 pr-3 pl-8 text-left transition"
        data-testid="task-summary"
        onClick={() => actions.toggleTasks(project.id)}
        title={`${bots.length} task bots, ${counts.queued} queued`}
        type="button"
      >
        <GroupAvatar active={working} members={bots} size={30} />
        {/* Up to two lines, so the last count ("5 blocked") isn't cut to "5 bloc…". */}
        <span className="text-fg-2 line-clamp-2 min-w-0 flex-1 text-[13px] leading-[1.35] font-medium">
          {needYou > 0 ? (
            <span className="text-fg">
              <span className="bg-attention mr-1.5 mb-px inline-block size-2 rounded-full" />
              {needYou} {needYou === 1 ? "needs" : "need"} you ·{" "}
            </span>
          ) : null}
          {/* A count stays with its word when the line wraps. */}
          {summary.replaceAll(COUNT_SPACE, "\u00a0")}
        </span>
        <ChevronRight
          className={cx(
            "text-fg-3 shrink-0 transition",
            expanded && "rotate-90"
          )}
          size={14}
        />
      </button>
      {expanded ? (
        <>
          {tasks.map(renderRow)}
          <QueuedRows project={project} />
        </>
      ) : null}
    </>
  );
}
