import { randomUUID } from "node:crypto";
import { addBot, freshMark } from "@/bots";
import { remoteUrl } from "@/git";
import type {
  TeammateTemplate,
  TeammateTemplateId,
} from "@/shared/teammate-templates";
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
  const routines: TeammateTemplate["routines"] = template.routines;
  for (const routine of routines) {
    store.routines.put({
      id: randomUUID(),
      botId: hired.id,
      name: routine.name,
      cron: routine.cron,
      instructions: fillTemplate(routine.instructions, facts),
      enabled: true,
      lastRunAt: null,
      createdAt: Date.now(),
      watch: watchOf(routine, facts),
      light: routine.light,
    });
  }
  return { bot: hired, isNew: true };
}

type Facts = Parameters<typeof fillTemplate>[1];
type TemplateRoutine = TeammateTemplate["routines"][number];
const TEMPLATE_ROUTINES = TEAMMATE_TEMPLATES.flatMap(
  ({ routines }: TeammateTemplate) => routines
);

/** A template routine's watch, filled in for its project. */
const watchOf = (routine: TemplateRoutine, facts: Facts) =>
  routine.watch?.map((command) => fillTemplate(command, facts));

/** Set once the routines teammates got before routines could watch have been given their watch. */
const WATCHES_ADDED = "templateWatchesAdded";

/**
 * Teammates hired before routines could watch got routines that wake the
 * model on every tick. One still exactly as its template wrote it (same name
 * and instructions, for the project as it is now) gets the template's watch.
 * Anything changed since is left as it is, and so is the model it runs on.
 * Runs once.
 */
export function addTemplateWatches(store: Store) {
  if (store.readState<boolean>(WATCHES_ADDED)) {
    return;
  }
  for (const project of store.projects.all()) {
    const chief = store.bots.get(project.chiefBotId);
    if (!chief) {
      continue;
    }
    const facts = {
      repo: project.name,
      base: project.baseBranch,
      chief: chief.name,
    };
    const teammates = new Set(teammatesOf(store, project).map((bot) => bot.id));
    for (const routine of store.routines.all()) {
      const template = TEMPLATE_ROUTINES.find(
        (candidate) =>
          candidate.name === routine.name &&
          fillTemplate(candidate.instructions, facts) === routine.instructions
      );
      const watch = template && watchOf(template, facts);
      if (watch && !routine.watch && teammates.has(routine.botId)) {
        store.routines.put({ ...routine, watch });
      }
    }
  }
  store.writeState(WATCHES_ADDED, true);
}
