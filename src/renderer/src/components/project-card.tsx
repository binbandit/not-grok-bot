import {
  BookText,
  CircleDashed,
  FolderGit2,
  GitBranch,
  GitMerge,
  Newspaper,
  ShieldCheck,
  SquareTerminal,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { confirmDialog } from "@/components/dialog";
import { BotAvatar } from "@/components/mark";
import { ChoiceSelect } from "@/components/models";
import { QueuedChip } from "@/components/project-tasks";
import { RiskChip } from "@/components/task-card";
import {
  Button,
  Chip,
  Group,
  Row,
  Toggle,
  textareaClass,
} from "@/components/ui";
import { api } from "@/lib/bridge";
import { actions, useStore } from "@/lib/store";
import type { ProjectPolicy } from "@/shared/policy";
import {
  MAX_TASK_BOTS,
  MERGE_POLICY_LABELS,
  maxTaskBotsOf,
  stageLabel,
} from "@/shared/policy";
import type { CommandPolicy, MergePolicy, Project } from "@/shared/types";
import { COMMAND_POLICIES, MERGE_POLICIES } from "@/shared/types";

// A chief's repo in its details: how the project runs (who merges, how many
// task bots at once, which commands ask), the chief's notes on the repo, and
// the task bots it has out. Telling the chief changes the same settings.

/** Queued tasks listed in the details before the rest are counted. */
const QUEUED_SHOWN = 8;

const MERGE_HINTS: Record<MergePolicy, string> = {
  human: "The chief reviews each task and rates its risk; you merge.",
  checks:
    "Work the chief approves merges once its checks pass (its CI, or the repo's own checks without a remote). High risk waits for you.",
  approved:
    "Work the chief approves merges right away. High risk waits for you.",
};

const COMMAND_HINTS: Record<CommandPolicy, string> = {
  ask: "Every command asks first.",
  routine:
    "The repo's test, build, lint and typecheck scripts and everyday git and gh run without asking.",
  allow: "Every command runs without asking.",
};

/** Shorter than the policies' full names, to fit beside "Commands". */
const COMMAND_CHOICES: Record<CommandPolicy, string> = {
  ask: "Ask every time",
  routine: "Routine dev commands",
  allow: "Allow all",
};

function PolicyRow({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <Row>
      {icon}
      <span className="shrink-0">{label}</span>
      <span className="flex min-w-0 flex-1 justify-end">{children}</span>
    </Row>
  );
}

function Policies({ project }: { project: Project }) {
  const merge = project.mergePolicy ?? "human";
  const commands = project.commandPolicy ?? "ask";
  const save = (patch: Partial<ProjectPolicy>) =>
    void api.updateProject(project.id, patch);
  return (
    <Group
      caption={`${MERGE_HINTS[merge]} ${COMMAND_HINTS[commands]} Or just tell the chief.`}
      title="How it runs"
    >
      <PolicyRow
        icon={<GitMerge className="text-fg-2 shrink-0" size={16} />}
        label="Merging"
      >
        <ChoiceSelect
          choices={MERGE_POLICIES.map((id) => ({
            id,
            label: MERGE_POLICY_LABELS[id],
          }))}
          inline
          label="Merging"
          onChange={(id) =>
            save({
              mergePolicy: MERGE_POLICIES.find((policy) => policy === id),
            })
          }
          value={merge}
        />
      </PolicyRow>
      {merge === "human" ? null : (
        <Row>
          <ShieldCheck className="text-fg-2 shrink-0" size={16} />
          <span className="flex-1">Only low-risk work</span>
          <Toggle
            checked={project.lowRiskOnly === true}
            label="Only low-risk work"
            onChange={(lowRiskOnly) => save({ lowRiskOnly })}
          />
        </Row>
      )}
      <PolicyRow
        icon={<Users className="text-fg-2 shrink-0" size={16} />}
        label="Task bots at once"
      >
        <ChoiceSelect
          choices={Array.from({ length: MAX_TASK_BOTS }, (_, i) => ({
            id: String(i + 1),
            label: String(i + 1),
          }))}
          inline
          label="Task bots at once"
          onChange={(count) => save({ maxTaskBots: Number(count) })}
          value={String(maxTaskBotsOf(project))}
        />
      </PolicyRow>
      <PolicyRow
        icon={<SquareTerminal className="text-fg-2 shrink-0" size={16} />}
        label="Commands"
      >
        <ChoiceSelect
          choices={COMMAND_POLICIES.map((id) => ({
            id,
            label: COMMAND_CHOICES[id],
          }))}
          inline
          label="Commands"
          onChange={(id) =>
            save({
              commandPolicy: COMMAND_POLICIES.find((policy) => policy === id),
            })
          }
          value={commands}
        />
      </PolicyRow>
      <Row>
        <Newspaper className="text-fg-2 shrink-0" size={16} />
        <span className="flex-1">Daily standup</span>
        <Toggle
          checked={project.standup !== false}
          label="Daily standup"
          onChange={(standup) => save({ standup })}
        />
      </Row>
    </Group>
  );
}

/** The chief's notes on the repo, which every task bot reads. You can edit them too. */
function RepoNotes({ project }: { project: Project }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(project.notes ?? "");
  useEffect(() => {
    if (!editing) {
      setText(project.notes ?? "");
    }
  }, [project.notes, editing]);
  return (
    <Group
      caption="What the chief learned about working in this repo. Every task bot reads it, and the chief keeps it current."
      title="Repo notes"
    >
      {editing ? (
        <div className="flex flex-col gap-2 p-3">
          <textarea
            aria-label="Repo notes"
            autoFocus
            className={`${textareaClass} bg-raised font-mono text-[12.5px]`}
            onChange={(event) => setText(event.target.value)}
            rows={10}
            value={text}
          />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setEditing(false)} size="sm" variant="ghost">
              Cancel
            </Button>
            <Button
              onClick={() => {
                void api.updateProject(project.id, { notes: text.trim() });
                setEditing(false);
              }}
              size="sm"
              variant="primary"
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <Row onClick={() => setEditing(true)}>
          <BookText
            className="text-fg-2 mt-0.5 shrink-0 self-start"
            size={16}
          />
          {project.notes ? (
            <span
              className="text-fg-2 line-clamp-5 flex-1 text-[12.5px] whitespace-pre-wrap"
              data-testid="repo-notes"
            >
              {project.notes}
            </span>
          ) : (
            <span className="text-fg-3 flex-1">
              The chief writes these as it studies the repo
            </span>
          )}
        </Row>
      )}
    </Group>
  );
}

function TaskBots({ project }: { project: Project }) {
  const taskBots = useStore(
    useShallow((state) =>
      state.bots.filter((bot) => bot.projectId === project.id && bot.task)
    )
  );
  const queue = project.queue ?? [];
  const hidden = queue.length - QUEUED_SHOWN;
  return (
    <Group
      caption={`Ask the chief for work and it spawns task bots, one branch each, ${maxTaskBotsOf(project)} at a time.`}
      title="Task bots"
    >
      {taskBots.length === 0 && queue.length === 0 ? (
        <Row className="text-fg-3 justify-center">None right now</Row>
      ) : null}
      {taskBots.map((taskBot) => (
        <Row
          key={taskBot.id}
          onClick={() => void actions.select(`dm:${taskBot.id}`)}
        >
          <BotAvatar mark={taskBot.mark} size={24} />
          <span className="min-w-0 flex-1 truncate">{taskBot.name}</span>
          {taskBot.task?.review ? (
            <RiskChip risk={taskBot.task.review.risk} />
          ) : null}
          <Chip className="shrink-0">
            {taskBot.task ? stageLabel(taskBot.task, project) : "Working"}
          </Chip>
        </Row>
      ))}
      {queue.slice(0, QUEUED_SHOWN).map((task) => (
        <Row key={task.id}>
          <span className="flex size-6 shrink-0 items-center justify-center">
            <CircleDashed className="text-fg-3" size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="text-fg-2 block truncate">{task.title}</span>
            {task.failed ? (
              <span className="selectable text-fg-3 line-clamp-2 block text-[12px]">
                {task.failed.error}
              </span>
            ) : null}
          </span>
          <QueuedChip task={task} />
        </Row>
      ))}
      {hidden > 0 ? (
        <Row className="text-fg-3 justify-center text-[12.5px]">
          and {hidden} more queued
        </Row>
      ) : null}
    </Group>
  );
}

/** A chief's repo, how it runs, and the task bots it has out. */
export function ProjectCard({ project }: { project: Project }) {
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
      </Group>
      <Policies project={project} />
      <TaskBots project={project} />
      <RepoNotes project={project} />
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
