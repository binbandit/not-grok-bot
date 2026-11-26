import { randomUUID } from "node:crypto";
import { addBot, freshMark } from "@/bots";
import { remoteUrl } from "@/git";
import type { TeammateTemplateId } from "@/shared/teammate-templates";
import { fillTemplate, TEAMMATE_TEMPLATES } from "@/shared/teammate-templates";
import type { Bot, Project } from "@/shared/types";
import type { Store } from "@/store";

// A project's teammates work in its main checkout alongside the chief and
// share its approval rules, but they own an ongoing job instead of tasks.

/** A project's standing teammates: everyone on it but its chief and task bots. */
export const teammatesOf = (store: Store, project: Project) =>
  store.bots
    .all()
    .filter(
      (bot) =>
        bot.projectId === project.id &&
        bot.id !== project.chiefBotId &&
        !bot.task
    );

/**
 * Hires a teammate from a template onto a project, with its routines set up.
 * Hiring one the project already has hands back the one it has.
 */
export async function hireTeammate(
  store: Store,
  projectId: string,
  templateId: TeammateTemplateId
): Promise<{ bot: Bot; isNew: boolean } | { error: string }> {
  const template = TEAMMATE_TEMPLATES.find(({ id }) => id === templateId);
  const found = store.projects.get(projectId);
  const chief = found && store.bots.get(found.chiefBotId);
  if (!(template && found && chief)) {
    return { error: "That project or teammate isn't around any more." };
  }
  const name = `${found.name} ${template.name}`;
  const existing = teammatesOf(store, found).find((bot) => bot.name === name);
  if (existing) {
    return { bot: existing, isNew: false };
  }
  // A remote may have been added since the project was; look again.
  const project = store.projects.put({
    ...found,
    remote: await remoteUrl(found.repoPath),
  });
  if (template.github && !project.remote) {
    return {
      error: `${template.name} works through GitHub, and ${project.name} has no remote. Add one (git remote add origin <url>), then try again.`,
    };
  }
  const facts = {
    repo: project.name,
    base: project.baseBranch,
    chief: chief.name,
  };
  const taken = store.bots
    .all()
    .some(
      (bot) =>
        bot.mark.color === template.mark.color &&
        bot.mark.shape === template.mark.shape
    );
  const { bot: hired } = addBot(store, {
    name,
    role: template.role,
    instructions: fillTemplate(template.instructions, facts),
    // Another repo's teammate of the same kind gets a color of its own.
    mark: taken ? freshMark(store, template.mark.shape) : template.mark,
    projectId: project.id,
  });
  for (const routine of template.routines) {
    store.routines.put({
      id: randomUUID(),
      botId: hired.id,
      name: routine.name,
      cron: routine.cron,
      instructions: fillTemplate(routine.instructions, facts),
      enabled: true,
      lastRunAt: null,
      createdAt: Date.now(),
    });
  }
  return { bot: hired, isNew: true };
}
