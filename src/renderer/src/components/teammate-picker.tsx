import { useState } from "react";
import { confirmDialog } from "@/components/dialog";
import { MarkGlyph } from "@/components/mark";
import { cx } from "@/components/ui";
import { api } from "@/lib/bridge";
import { actions, useStore } from "@/lib/store";
import { TEAMMATE_TEMPLATES } from "@/shared/teammate-templates";
import type { Project } from "@/shared/types";

async function hire(
  project: Project,
  template: (typeof TEAMMATE_TEMPLATES)[number]
) {
  const result = await api.hireTeammate(project.id, template.id);
  if ("error" in result) {
    await confirmDialog({
      title: `Couldn't add ${template.name}`,
      message: result.error,
      cancellable: false,
    });
    return;
  }
  actions.openModal(null);
  await actions.select(result.conversationId);
}

/**
 * New chat's teammates for a repo: a CI watcher, a reviewer, a triager, a
 * gardener. With several projects it starts on the one whose chat is open.
 */
export function TeammatePicker() {
  const projects = useStore((state) => state.projects);
  const bots = useStore((state) => state.bots);
  const openProjectId = useStore(
    (state) =>
      state.bots.find(({ id }) => `dm:${id}` === state.selectedId)?.projectId
  );
  const [pickedId, setPickedId] = useState(openProjectId);
  const project =
    projects.find(({ id }) => id === pickedId) ?? projects.at(0) ?? null;
  if (!project) {
    return null;
  }
  const hired = new Set(
    bots.filter((bot) => bot.projectId === project.id).map((bot) => bot.name)
  );
  const templates = TEAMMATE_TEMPLATES.filter(
    (template) => !hired.has(`${project.name} ${template.name}`)
  );
  return (
    <section className="mt-5">
      <div className="mb-1.5 flex items-center gap-3 px-3">
        <h3 className="text-fg-2 shrink-0 text-[12px]">
          Teammates for {projects.length > 1 ? "a repo" : project.name}
        </h3>
        {projects.length > 1 ? (
          // Many repos scroll sideways rather than wrapping the header.
          <div className="ml-auto flex min-w-0 [scrollbar-width:none] gap-1 overflow-x-auto">
            {projects.map((candidate) => (
              <button
                aria-pressed={candidate.id === project.id}
                className={cx(
                  "h-6 shrink-0 rounded-full px-2.5 text-[12px] transition",
                  candidate.id === project.id
                    ? "bg-surface-strong text-fg font-medium"
                    : "text-fg-2 hover:bg-surface"
                )}
                key={candidate.id}
                onClick={() => setPickedId(candidate.id)}
                type="button"
              >
                {candidate.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {templates.length > 0 ? (
        <div className="grid grid-cols-2 gap-2">
          {templates.map((template) => (
            <button
              className="bg-surface hover:bg-surface-strong flex items-start gap-3 rounded-2xl p-3 text-left transition"
              key={template.id}
              onClick={() => void hire(project, template)}
              type="button"
            >
              <MarkGlyph className="shrink-0" mark={template.mark} size={36} />
              <span className="min-w-0">
                <span className="block text-[13.5px] font-medium">
                  {template.name}
                </span>
                <span className="text-fg-2 mt-0.5 line-clamp-2 block text-[12px]">
                  {template.blurb}
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-fg-3 px-3 text-[12px]">
          {project.name} has every teammate already.
        </p>
      )}
    </section>
  );
}
