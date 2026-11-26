import {
  CircleAlert,
  CircleDashed,
  CircleDot,
  GitMerge,
  GitPullRequest,
  Loader2,
} from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { confirmDialog } from "@/components/dialog";
import { Button, cx, Group, Row } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type { TaskStage } from "@/shared/policy";
import { stageLabel, taskStage } from "@/shared/policy";
import type { Bot, BotTask, Project, Risk } from "@/shared/types";

// A task bot's card keeps only what a lead needs: where it stands, how risky
// the chief judged it, and the one thing to do next. Anything else (a closer
// look, changes, discarding it) is something you ask the chief.

const STAGE_ICONS: Record<TaskStage, ReactNode> = {
  working: <CircleDashed className="text-fg-2" size={16} />,
  queued: <CircleDashed className="text-fg-3" size={16} />,
  reviewing: <CircleDot className="text-fg-2" size={16} />,
  merging: <Loader2 className="text-fg-2 animate-spin" size={16} />,
  ready: <CircleDot className="text-success" size={16} />,
  blocked: <CircleAlert className="text-danger" size={16} />,
};

const RISK_TONES: Record<Risk, string> = {
  low: "bg-success/12 text-success",
  medium: "bg-fg/[0.06] text-fg-2",
  high: "bg-danger/12 text-danger",
};

export function RiskChip({ risk }: { risk: Risk }) {
  return (
    <span
      className={cx(
        "inline-block h-[18px] shrink-0 rounded-md px-1.5 text-[11px] leading-[18px] font-medium",
        RISK_TONES[risk]
      )}
    >
      {risk[0]?.toUpperCase()}
      {risk.slice(1)} risk
    </span>
  );
}

/** Merges locally, offering to hand a conflict straight back to the bot. */
function MergeButton({ bot, project }: { bot: Bot; project: Project }) {
  const [merging, setMerging] = useState(false);
  return (
    <Button
      disabled={merging}
      onClick={async () => {
        const confirmed = await confirmDialog({
          title: `Merge ${bot.name} into ${project.baseBranch}?`,
          message: `Merges ${bot.task?.branch} into ${project.baseBranch} in your checkout, then retires the bot.`,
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
  );
}

/**
 * The one thing a lead does next: merge it here, or open its pull request.
 * Null while there's nothing to do, so the card leaves no empty row.
 */
function primaryAction(
  bot: Bot,
  task: BotTask,
  project: Project
): ReactNode | null {
  if (task.prUrl) {
    return (
      <a
        className="bg-accent text-accent-fg inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-[13.5px] font-medium transition hover:opacity-90 active:scale-[0.98]"
        href={task.prUrl}
        rel="noreferrer"
        target="_blank"
      >
        <GitPullRequest size={15} /> Open pull request
      </a>
    );
  }
  const stage = taskStage(task, project);
  return !project.remote && (stage === "ready" || stage === "reviewing") ? (
    <MergeButton bot={bot} project={project} />
  ) : null;
}

export function TaskCard({
  bot,
  task,
  project,
}: {
  bot: Bot;
  task: BotTask;
  project: Project | undefined;
}) {
  const chiefName = useStore(
    (state) => state.bots.find(({ id }) => id === task.chiefId)?.name
  );
  const stage = taskStage(task, project);
  // Under where it stands: what it's stuck on, or why the chief rated it so, and how far behind it is.
  const details = [
    stage === "blocked" ? task.blocker : task.review?.reason,
    task.behind && project
      ? `Behind ${project.baseBranch} by ${task.behind} ${task.behind === 1 ? "commit" : "commits"}`
      : null,
  ].filter(Boolean);
  const action = project ? primaryAction(bot, task, project) : null;
  return (
    <Group
      caption={`Ask ${chiefName ?? "the chief"} for anything else: a closer look, changes, or to drop it.`}
      title="Task"
    >
      <Row>
        <span className="selectable text-fg-2 line-clamp-6 flex-1 whitespace-pre-wrap">
          {task.description}
        </span>
      </Row>
      <Row>
        {STAGE_ICONS[stage]}
        <span className="min-w-0 flex-1">
          <span className="block font-medium" data-testid="task-stage">
            {stageLabel(task, project)}
          </span>
          {details.map((detail) => (
            <span
              className="selectable text-fg-3 line-clamp-3 block text-[12px]"
              key={detail}
            >
              {detail}
            </span>
          ))}
        </span>
        {task.review ? <RiskChip risk={task.review.risk} /> : null}
      </Row>
      {action ? <div className="flex flex-col p-3">{action}</div> : null}
    </Group>
  );
}
