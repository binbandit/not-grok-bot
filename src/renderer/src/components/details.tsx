import {
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  FileDown,
  FileText,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Loader2,
  Monitor,
  Play,
  Plus,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { confirmDialog } from "@/components/dialog";
import { BotAvatar, GroupAvatar, MarkGlyph } from "@/components/mark";
import { Slot } from "@/components/mod-ui";
import { BotModelRows } from "@/components/models";
import { conversationTitle, exportChat } from "@/components/sidebar";
import {
  Button,
  Chip,
  cx,
  Field,
  Group,
  IconButton,
  inputClass,
  Row,
  Toggle,
  textareaClass,
} from "@/components/ui";
import { api } from "@/lib/bridge";
import { describeCron } from "@/lib/format";
import { actions, useStore } from "@/lib/store";
import { modBot } from "@/shared/mod-views";
import type {
  Bot,
  BotTask,
  Conversation,
  MarkColor,
  Project,
  Routine,
} from "@/shared/types";
import { MARK_COLORS, MARK_SHAPES } from "@/shared/types";

type Page =
  | { kind: "main" }
  | { kind: "instructions" }
  | { kind: "routine"; routineId: string | null };

function PanelHeader({
  title,
  onBack,
  action,
}: {
  title: ReactNode;
  onBack?: () => void;
  action?: ReactNode;
}) {
  return (
    <header className="drag flex h-[54px] shrink-0 items-center gap-2 px-3">
      {onBack ? (
        <IconButton className="bg-surface" label="Back" onClick={onBack}>
          <ChevronLeft size={17} />
        </IconButton>
      ) : (
        <IconButton
          label="Close"
          onClick={() => actions.togglePanel("details")}
        >
          <X size={16} />
        </IconButton>
      )}
      <span className="flex-1 truncate text-[14px] font-semibold">{title}</span>
      {action}
    </header>
  );
}

/** Name, role, and the character picker: 11 colors × 8 shapes. */
function Identity({ bot }: { bot: Bot }) {
  const [name, setName] = useState(bot.name);
  const [role, setRole] = useState(bot.role);
  useEffect(() => {
    setName(bot.name);
    setRole(bot.role);
  }, [bot.name, bot.role]);

  return (
    <>
      <div className="flex justify-center pt-2 pb-4">
        <MarkGlyph mark={bot.mark} size={88} />
      </div>
      <div className="bg-surface overflow-hidden rounded-2xl text-center">
        <input
          aria-label="Name"
          className="selectable border-line h-12 w-full border-b bg-transparent text-center text-[16px] font-semibold outline-none"
          onBlur={() =>
            name.trim() &&
            name !== bot.name &&
            void api.updateBot(bot.id, { name: name.trim() })
          }
          onChange={(event) => setName(event.target.value)}
          value={name}
        />
        <input
          aria-label="Role"
          className="selectable text-fg-2 placeholder:text-fg-3 h-10 w-full bg-transparent text-center text-[13px] outline-none"
          onBlur={() =>
            role !== bot.role &&
            void api.updateBot(bot.id, { role: role.trim() })
          }
          onChange={(event) => setRole(event.target.value)}
          placeholder="What's their job?"
          value={role}
        />
      </div>
      <Group caption="How this bot's mark looks everywhere" title="Character">
        <div className="grid grid-cols-6 justify-items-center gap-y-3 p-4">
          {(Object.keys(MARK_COLORS) as MarkColor[]).map((color) => (
            <button
              aria-label={color}
              className={cx(
                "size-7 rounded-full transition hover:scale-110",
                // Black would vanish on a dark sheet without the marks' outline.
                color === "black" && "mark-black",
                bot.mark.color === color &&
                  "ring-2 ring-offset-2 ring-offset-surface"
              )}
              key={color}
              onClick={() =>
                void api.updateBot(bot.id, { mark: { ...bot.mark, color } })
              }
              style={{
                background: MARK_COLORS[color],
                ["--tw-ring-color" as string]: MARK_COLORS[color],
              }}
              type="button"
            />
          ))}
        </div>
        <div className="border-line flex justify-between border-t px-3 py-3">
          {MARK_SHAPES.map((shape) => (
            <button
              aria-label={shape}
              className={cx(
                "rounded-full p-1 transition hover:bg-surface-strong",
                bot.mark.shape === shape && "bg-raised ring-1 ring-line"
              )}
              key={shape}
              onClick={() =>
                void api.updateBot(bot.id, { mark: { ...bot.mark, shape } })
              }
              type="button"
            >
              <MarkGlyph mark={{ ...bot.mark, shape }} size={26} />
            </button>
          ))}
        </div>
      </Group>
    </>
  );
}

function RoutineEditor({
  bot,
  routineId,
  onDone,
}: {
  bot: Bot;
  routineId: string | null;
  onDone: () => void;
}) {
  const existing = useStore((state) =>
    state.routines.find((routine) => routine.id === routineId)
  );
  const [name, setName] = useState(existing?.name ?? "");
  const [instructions, setInstructions] = useState(
    existing?.instructions ?? ""
  );
  const [cadence, setCadence] = useState<
    "daily" | "weekdays" | "weekly" | "hourly" | "custom"
  >(existing ? "custom" : "daily");
  const [time, setTime] = useState("08:00");
  const [weekday, setWeekday] = useState("1");
  const [custom, setCustom] = useState(existing?.cron ?? "0 8 * * *");
  const [notes, setNotes] = useState(existing?.state ?? "");
  const [preview, setPreview] = useState("");

  const [hour = "8", minute = "0"] = time
    .split(":")
    .map((part) => String(Number(part)));
  const cron =
    cadence === "daily"
      ? `${minute} ${hour} * * *`
      : cadence === "weekdays"
        ? `${minute} ${hour} * * 1-5`
        : cadence === "weekly"
          ? `${minute} ${hour} * * ${weekday}`
          : cadence === "hourly"
            ? "0 * * * *"
            : custom;

  useEffect(() => {
    let live = true;
    void api.describeCron(cron).then((result) => {
      if (live) {
        setPreview(
          result.ok
            ? `${describeCron(cron)} · next ${new Date(result.next).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`
            : result.error
        );
      }
    });
    return () => {
      live = false;
    };
  }, [cron]);

  const save = async () => {
    await api.saveRoutine(routineId, {
      botId: bot.id,
      name: name.trim(),
      instructions: instructions.trim(),
      cron,
      // Runs keep updating the notes, so only an edit here replaces them.
      ...(notes === (existing?.state ?? "") ? {} : { state: notes || null }),
    });
    onDone();
  };

  return (
    <>
      <PanelHeader
        action={
          <Button
            disabled={!(name.trim() && instructions.trim())}
            onClick={() => void save()}
            size="sm"
            variant="primary"
          >
            Save
          </Button>
        }
        onBack={onDone}
        title={existing ? "Edit routine" : "New routine"}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        <Field label="Name">
          {(id) => (
            <input
              className={inputClass}
              id={id}
              onChange={(event) => setName(event.target.value)}
              placeholder="Weekly meal prep"
              value={name}
            />
          )}
        </Field>
        <Field hint={preview} label="When">
          {() => (
            <div className="flex flex-col gap-2">
              <select
                className={inputClass}
                onChange={(event) =>
                  setCadence(event.target.value as typeof cadence)
                }
                value={cadence}
              >
                <option value="daily">Every day</option>
                <option value="weekdays">Weekdays</option>
                <option value="weekly">Every week</option>
                <option value="hourly">Every hour</option>
                <option value="custom">Custom (cron)</option>
              </select>
              {cadence === "weekly" && (
                <select
                  className={inputClass}
                  onChange={(event) => setWeekday(event.target.value)}
                  value={weekday}
                >
                  {[
                    "Sunday",
                    "Monday",
                    "Tuesday",
                    "Wednesday",
                    "Thursday",
                    "Friday",
                    "Saturday",
                  ].map((day, i) => (
                    <option key={day} value={i}>
                      {day}
                    </option>
                  ))}
                </select>
              )}
              {(cadence === "daily" ||
                cadence === "weekdays" ||
                cadence === "weekly") && (
                <input
                  className={inputClass}
                  onChange={(event) => setTime(event.target.value)}
                  type="time"
                  value={time}
                />
              )}
              {cadence === "custom" && (
                <input
                  className={`${inputClass} font-mono`}
                  onChange={(event) => setCustom(event.target.value)}
                  placeholder="41 8 * * 0"
                  value={custom}
                />
              )}
            </div>
          )}
        </Field>
        <Field label="What to do">
          {(id) => (
            <textarea
              className={textareaClass}
              id={id}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder="Send the week's menu, cook order and grocery list."
              rows={6}
              value={instructions}
            />
          )}
        </Field>
        {existing?.state ? (
          <Field
            hint={`What ${bot.name} noted last time, so it only reports what's new. Clear it to start fresh.`}
            label="Notes for next run"
          >
            {(id) => (
              <textarea
                className={`${textareaClass} font-mono text-[12.5px]`}
                id={id}
                onChange={(event) => setNotes(event.target.value)}
                rows={4}
                value={notes}
              />
            )}
          </Field>
        ) : null}
        {existing && (
          <div className="mt-5 flex gap-2">
            <Button onClick={() => void api.runRoutine(existing.id)}>
              <Play size={14} /> Run now
            </Button>
            <Button
              onClick={() => {
                void api.deleteRoutine(existing.id);
                onDone();
              }}
              variant="danger"
            >
              <Trash2 size={14} /> Delete
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

function InstructionsEditor({ bot, onDone }: { bot: Bot; onDone: () => void }) {
  const [text, setText] = useState(bot.instructions);
  return (
    <>
      <PanelHeader
        action={
          <Button
            onClick={() => {
              void api.updateBot(bot.id, { instructions: text });
              onDone();
            }}
            size="sm"
            variant="primary"
          >
            Save
          </Button>
        }
        onBack={onDone}
        title="Instructions"
      />
      <div className="min-h-0 flex-1 px-4 pb-4">
        <textarea
          autoFocus
          className={`${textareaClass} h-full`}
          onChange={(event) => setText(event.target.value)}
          placeholder={`What should ${bot.name} do, and how?`}
          value={text}
        />
      </div>
    </>
  );
}

function RoutineRow({
  routine,
  onOpen,
}: {
  routine: Routine;
  onOpen: () => void;
}) {
  return (
    <Row>
      <button
        className="min-w-0 flex-1 text-left"
        onClick={onOpen}
        type="button"
      >
        <div className="truncate font-medium">{routine.name}</div>
        <div className="text-fg-2 truncate text-[12px]">
          {describeCron(routine.cron)}
        </div>
      </button>
      <Toggle
        checked={routine.enabled}
        label={`${routine.name} enabled`}
        onChange={(enabled) =>
          void api.saveRoutine(routine.id, {
            botId: routine.botId,
            name: routine.name,
            instructions: routine.instructions,
            cron: routine.cron,
            enabled,
          })
        }
      />
    </Row>
  );
}

/** Which model this bot thinks with. Empty means the gateway's default. */
/** What a temporary task bot is doing, and the two ways it leaves: merged or discarded. */
function TaskCard({
  bot,
  task,
  project,
}: {
  bot: Bot;
  task: BotTask;
  project: Project | undefined;
}) {
  const [checking, setChecking] = useState(false);
  const [merging, setMerging] = useState(false);
  // Without a remote there's no pull request, so the merge happens here.
  const mergeHere = project && !project.remote;
  return (
    <Group
      caption="It retires on its own once its branch is merged; checked every minute."
      title="Task"
    >
      <Row>
        <span className="selectable text-fg-2 flex-1 whitespace-pre-wrap">
          {task.description}
        </span>
      </Row>
      <Row>
        <GitBranch className="text-fg-2" size={16} />
        <span className="min-w-0 flex-1">
          <code className="selectable block truncate font-mono text-[12.5px]">
            {task.branch}
          </code>
          {task.behind && project ? (
            <span className="text-fg-3 block text-[12px]">
              Behind {project.baseBranch} by {task.behind}{" "}
              {task.behind === 1 ? "commit" : "commits"}
            </span>
          ) : null}
        </span>
        <Chip>
          {task.status === "review"
            ? task.prUrl
              ? "PR open"
              : "Ready to merge"
            : "Working"}
        </Chip>
      </Row>
      {task.prUrl ? (
        <Row>
          <GitPullRequest className="text-fg-2" size={16} />
          <a
            className="text-link min-w-0 flex-1 truncate"
            href={task.prUrl}
            rel="noreferrer"
            target="_blank"
          >
            {task.prUrl.replace("https://github.com/", "")}
          </a>
        </Row>
      ) : null}
      <Row onClick={() => void api.revealInFinder(task.worktreePath)}>
        <FolderOpen className="text-fg-2" size={16} />
        <span className="flex-1">Show worktree in Finder</span>
      </Row>
      <div className="flex flex-col gap-2 p-3">
        {mergeHere ? (
          <Button
            disabled={merging}
            onClick={async () => {
              const confirmed = await confirmDialog({
                title: `Merge ${bot.name} into ${project.baseBranch}?`,
                message: `Merges ${task.branch} into ${project.baseBranch} in your checkout, then retires the bot.`,
                confirmLabel: "Merge",
              });
              if (!confirmed) {
                return;
              }
              setMerging(true);
              const result = await api.mergeTask(bot.id);
              setMerging(false);
              if (!("error" in result)) {
                return;
              }
              // A conflict is the bot's to fix: offer to hand it straight back.
              const askToUpdate = await confirmDialog({
                title: "Couldn't merge",
                message: result.error,
                ...(result.conflicts
                  ? {
                      confirmLabel: `Ask ${bot.name} to update its branch`,
                      cancelLabel: "Not now",
                    }
                  : { cancellable: false }),
              });
              if (askToUpdate && result.conflicts) {
                await api.askToUpdateBranch(bot.id);
              }
            }}
            variant="primary"
          >
            {merging ? (
              <Loader2 className="animate-spin" size={15} />
            ) : (
              <GitMerge size={15} />
            )}{" "}
            Merge into {project.baseBranch}
          </Button>
        ) : null}
        <Button
          onClick={async () => {
            const confirmed = await confirmDialog({
              title: `Retire ${bot.name}?`,
              message:
                "Use this once its work is merged. Its worktree and local branch are removed.",
              confirmLabel: "Retire",
            });
            if (confirmed) {
              await api.retireTask(bot.id, "merged");
            }
          }}
          variant={mergeHere ? "secondary" : "primary"}
        >
          <CircleCheck size={15} />{" "}
          {mergeHere ? "Already merged, retire it" : "Merged, retire it"}
        </Button>
        <div className="flex gap-2">
          <Button
            className="flex-1"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              await api.checkMerges();
              setChecking(false);
            }}
          >
            {checking ? <Loader2 className="animate-spin" size={14} /> : null}
            Check if merged
          </Button>
          <Button
            className="flex-1"
            onClick={async () => {
              const confirmed = await confirmDialog({
                title: `Discard ${bot.name}?`,
                message:
                  "Its branch, worktree and any unmerged work are deleted.",
                confirmLabel: "Discard",
                danger: true,
              });
              if (confirmed) {
                await api.retireTask(bot.id, "discarded");
              }
            }}
            variant="danger"
          >
            Discard
          </Button>
        </div>
      </div>
    </Group>
  );
}

/** A chief's repo and the task bots it has out. */
function ProjectCard({ project }: { project: Project }) {
  const taskBots = useStore(
    useShallow((state) =>
      state.bots.filter((bot) => bot.projectId === project.id && bot.task)
    )
  );
  return (
    <>
      <Group
        caption="Task bots work in their own worktrees, but their commands still run on this Mac."
        title="Project"
      >
        <Row onClick={() => void api.revealInFinder(project.repoPath)}>
          <FolderGit2 className="text-fg-2" size={16} />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{project.name}</span>
            <span className="text-fg-3 block truncate text-[12px]">
              {project.repoPath}
            </span>
          </span>
        </Row>
        <Row>
          <GitBranch className="text-fg-2" size={16} />
          <span className="flex-1">Base branch</span>
          <code className="text-fg-2 font-mono text-[12.5px]">
            {project.baseBranch}
          </code>
        </Row>
        <Row>
          <SquareTerminal className="text-fg-2" size={16} />
          <span className="flex-1">Run commands without asking</span>
          <Toggle
            checked={project.commandPolicy === "allow"}
            label="Run commands without asking"
            onChange={(allow) =>
              void api.updateProject(project.id, {
                commandPolicy: allow ? "allow" : "ask",
              })
            }
          />
        </Row>
      </Group>
      <Group
        caption="Ask the chief for work and it spawns task bots, one branch each."
        title="Task bots"
      >
        {taskBots.length === 0 ? (
          <Row className="text-fg-3 justify-center">None right now</Row>
        ) : null}
        {taskBots.map((taskBot) => (
          <Row
            key={taskBot.id}
            onClick={() => void actions.select(`dm:${taskBot.id}`)}
          >
            <BotAvatar mark={taskBot.mark} size={24} />
            <span className="min-w-0 flex-1 truncate">{taskBot.name}</span>
            <Chip>
              {taskBot.task?.status === "review" ? "In review" : "Working"}
            </Chip>
          </Row>
        ))}
      </Group>
      <Group>
        <Row
          className="text-danger justify-center"
          onClick={async () => {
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
          }}
        >
          Remove project
        </Row>
      </Group>
    </>
  );
}

function BotDetails({ bot }: { bot: Bot }) {
  const [page, setPage] = useState<Page>({ kind: "main" });
  const routines = useStore(
    useShallow((state) =>
      state.routines.filter((routine) => routine.botId === bot.id)
    )
  );
  const memories = useStore(
    useShallow((state) =>
      state.memories.filter((memory) => memory.botId === bot.id)
    )
  );
  const connectors = useStore((state) => state.connectors);
  const project = useStore((state) =>
    state.projects.find((candidate) => candidate.id === bot.projectId)
  );

  if (page.kind === "instructions") {
    return (
      <InstructionsEditor bot={bot} onDone={() => setPage({ kind: "main" })} />
    );
  }
  if (page.kind === "routine") {
    return (
      <RoutineEditor
        bot={bot}
        onDone={() => setPage({ kind: "main" })}
        routineId={page.routineId}
      />
    );
  }

  return (
    <>
      <PanelHeader title="Details" />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8">
        <Identity bot={bot} />
        {bot.task ? (
          <TaskCard bot={bot} project={project} task={bot.task} />
        ) : null}
        {project?.chiefBotId === bot.id ? (
          <ProjectCard project={project} />
        ) : null}

        <Group>
          <Row onClick={() => setPage({ kind: "instructions" })}>
            <FileText className="text-fg-2" size={16} />
            <span className="flex-1">Instructions</span>
            <ChevronRight className="text-fg-3" size={16} />
          </Row>
          <BotModelRows bot={bot} />
          <Row onClick={() => actions.openComputer(bot.id)}>
            <Monitor className="text-fg-2" size={16} />
            <span className="flex-1">Open computer</span>
            <ChevronRight className="text-fg-3" size={16} />
          </Row>
        </Group>

        <Group title="Routines">
          {routines.length === 0 && (
            <Row className="text-fg-3 justify-center">No routines yet</Row>
          )}
          {routines.map((routine) => (
            <RoutineRow
              key={routine.id}
              onOpen={() => setPage({ kind: "routine", routineId: routine.id })}
              routine={routine}
            />
          ))}
          <Row
            className="text-link"
            onClick={() => setPage({ kind: "routine", routineId: null })}
          >
            <Plus size={16} /> Add routine
          </Row>
        </Group>

        <Group
          caption={`${bot.name} saves facts here with remember, and sees them in every chat.`}
          title="Memory"
        >
          {memories.length === 0 && (
            <Row className="text-fg-3 justify-center">Nothing saved yet</Row>
          )}
          {memories.map((memory) => (
            <Row key={memory.id}>
              <span className="selectable flex-1">{memory.text}</span>
              <IconButton
                className="text-fg-3 size-6"
                label="Forget"
                onClick={() => void api.deleteMemory(memory.id)}
              >
                <X size={13} />
              </IconButton>
            </Row>
          ))}
        </Group>

        <Group title="Connectors">
          {connectors.map((connector) => (
            <Row key={connector.id}>
              <span className="flex-1">
                <span className="block">{connector.name}</span>
                {connector.description ? (
                  <span className="text-fg-2 block text-[12px]">
                    {connector.description}
                  </span>
                ) : null}
              </span>
              <Toggle
                checked={bot.connectorIds.includes(connector.id)}
                label={connector.name}
                onChange={(enabled) =>
                  void api.updateBot(bot.id, {
                    connectorIds: enabled
                      ? [...bot.connectorIds, connector.id]
                      : bot.connectorIds.filter((id) => id !== connector.id),
                  })
                }
              />
            </Row>
          ))}
          <Row
            className="text-link"
            onClick={() =>
              actions.openModal({ kind: "settings", tab: "connectors" })
            }
          >
            <Plus size={16} />{" "}
            {connectors.length === 0 ? "Add a connector" : "Manage connectors"}
          </Row>
        </Group>

        <Slot
          name="details.sections"
          props={() => ({ bot: modBot(bot, useStore.getState().projects) })}
        />

        <ExportChatRow conversationId={`dm:${bot.id}`} />

        {/* A chief goes with its project, and a task bot by being merged or discarded. */}
        {bot.task || project?.chiefBotId === bot.id ? null : (
          <Group>
            <Row
              className="text-danger justify-center"
              onClick={async () => {
                const confirmed = await confirmDialog({
                  title: `Delete ${bot.name}?`,
                  message:
                    "Their chat, routines and memory go too. Files on the computer stay.",
                  confirmLabel: "Delete",
                  danger: true,
                });
                if (confirmed) {
                  await api.deleteBot(bot.id);
                }
              }}
            >
              Delete bot
            </Row>
          </Group>
        )}
      </div>
    </>
  );
}

function ExportChatRow({ conversationId }: { conversationId: string }) {
  return (
    <Group>
      <Row onClick={() => void exportChat(conversationId)}>
        <FileDown className="text-fg-2" size={16} />
        <span className="flex-1">Export chat…</span>
      </Row>
    </Group>
  );
}

function GroupDetails({ conversation }: { conversation: Conversation }) {
  const bots = useStore((state) => state.bots);
  const members = conversation.botIds.flatMap(
    (id) => bots.find((bot) => bot.id === id) ?? []
  );
  const [name, setName] = useState(conversation.name ?? "");
  useEffect(() => setName(conversation.name ?? ""), [conversation.name]);

  return (
    <>
      <PanelHeader title="Group details" />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8">
        <div className="flex justify-center pt-2 pb-4">
          <GroupAvatar members={members} size={88} />
        </div>
        <div className="bg-surface overflow-hidden rounded-2xl">
          <input
            aria-label="Group name"
            className="selectable placeholder:text-fg-3 h-12 w-full bg-transparent text-center text-[16px] font-semibold outline-none"
            onBlur={() =>
              name !== (conversation.name ?? "") &&
              void api.updateConversation(conversation.id, {
                name: name.trim() || null,
              })
            }
            onChange={(event) => setName(event.target.value)}
            placeholder={conversationTitle(
              { ...conversation, name: null },
              bots
            )}
            value={name}
          />
        </div>
        <Group
          caption={`${members[0]?.name ?? "The first bot"} answers when nobody is @mentioned.`}
          title="Members"
        >
          {members.map((bot) => (
            <Row
              key={bot.id}
              onClick={() => void actions.select(`dm:${bot.id}`)}
            >
              <BotAvatar mark={bot.mark} size={28} />
              <span className="flex-1">
                <span className="block font-medium">{bot.name}</span>
                <span className="text-fg-2 block text-[12px]">{bot.role}</span>
              </span>
              <ChevronRight className="text-fg-3" size={16} />
            </Row>
          ))}
        </Group>
        <ExportChatRow conversationId={conversation.id} />
        <Group>
          <Row
            className="text-danger justify-center"
            onClick={async () => {
              const confirmed = await confirmDialog({
                title: "Delete group?",
                message:
                  "Its messages will be deleted. The bots stay on your team.",
                confirmLabel: "Delete",
                danger: true,
              });
              if (confirmed) {
                await api.deleteConversation(conversation.id);
              }
            }}
          >
            Delete group
          </Row>
        </Group>
      </div>
    </>
  );
}

export function DetailsPanel({ conversation }: { conversation: Conversation }) {
  const bot = useStore((state) =>
    state.bots.find((candidate) => candidate.id === conversation.botIds[0])
  );
  return (
    <aside
      className="border-line bg-bg flex h-full w-[380px] shrink-0 flex-col border-l"
      data-testid="details"
    >
      {conversation.kind === "group" ? (
        <GroupDetails conversation={conversation} />
      ) : (
        bot && <BotDetails bot={bot} key={bot.id} />
      )}
    </aside>
  );
}
