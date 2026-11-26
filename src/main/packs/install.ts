import type { Pack, PackBot, PackConnector, PackMod } from "@/packs/format";
import { REPO_PLACEHOLDER } from "@/packs/format";
import type { PackPreview } from "@/shared/packs";
import type { Connector, Skill } from "@/shared/types";

// Fits a pack into this team before anything is written: names that clash
// get a suffix, and a skill, connector or mod the team already has the same
// of is shared rather than copied. Pure, so the preview and the import agree.

/** What's here already that a pack could clash with. */
export type Installed = {
  botNames: string[];
  skills: Skill[];
  connectors: Connector[];
  /** Folders in mods/. */
  modFolders: string[];
  /** Folders in mods/ whose files are exactly the pack's mod of that folder. */
  identicalMods: string[];
};

export type ImportPlan = ReturnType<typeof planImport>;

/** "Deal Scout", then "Deal Scout 2", "Deal Scout 3"… ignoring case. */
export function uniqueName(wanted: string, taken: Iterable<string>) {
  const names = new Set([...taken].map((name) => name.toLowerCase()));
  let candidate = wanted;
  for (let n = 2; names.has(candidate.toLowerCase()); n++) {
    candidate = `${wanted} ${n}`;
  }
  return candidate;
}

/** Mod folders keep to 32 characters, since tool names are built from them. */
const MAX_FOLDER = 32;

function uniqueFolder(wanted: string, taken: ReadonlySet<string>) {
  let candidate = wanted;
  for (let n = 2; taken.has(candidate); n++) {
    const suffix = `-${n}`;
    candidate = `${wanted.slice(0, MAX_FOLDER - suffix.length)}${suffix}`;
  }
  return candidate;
}

/** Where a connector reaches, which makes two connectors the same server. */
export const connectorTarget = (connector: PackConnector | Connector) =>
  connector.kind === "http"
    ? connector.url
    : [connector.command, ...connector.args].join(" ");

/** A team's bot with {repo} filled in for the repo it joins. */
function forRepo(bot: PackBot, repo: string): PackBot {
  const fill = (text: string) => text.replaceAll(REPO_PLACEHOLDER, repo);
  return {
    ...bot,
    name: fill(bot.name),
    role: fill(bot.role),
    instructions: fill(bot.instructions),
    routines: bot.routines.map((routine) => ({
      ...routine,
      name: fill(routine.name),
      instructions: fill(routine.instructions),
      ...(routine.notes === undefined ? {} : { notes: fill(routine.notes) }),
    })),
    ...(bot.memories ? { memories: bot.memories.map(fill) } : {}),
  };
}

/**
 * `repo` is the name of the repo a team pack joins; until one is picked, the
 * preview shows the one it was shared from.
 */
export function planImport(pack: Pack, installed: Installed, repo?: string) {
  const { team } = pack;
  const botNames = [...installed.botNames];
  const bots = pack.bots.map((packed) => {
    const source = team ? forRepo(packed, repo ?? team.repo) : packed;
    const lead = packed.name === team?.lead;
    // A team's lead becomes the repo's chief, which the import names against the others itself.
    const name = lead ? source.name : uniqueName(source.name, botNames);
    botNames.push(name);
    return { source, name, lead };
  });

  const skillNames = installed.skills.map((skill) => skill.name);
  const skills = pack.skills.map((source) => {
    const same = installed.skills.find(
      (skill) =>
        skill.name.toLowerCase() === source.name.toLowerCase() &&
        skill.body === source.body &&
        skill.description === source.description
    );
    if (same) {
      return { source, name: same.name, reuse: same.id };
    }
    const name = uniqueName(source.name, skillNames);
    skillNames.push(name);
    return { source, name, reuse: null };
  });

  const connectorNames = installed.connectors.map(
    (connector) => connector.name
  );
  const connectors = pack.connectors.map((source) => {
    const same = installed.connectors.find(
      (connector) =>
        connector.kind === source.kind &&
        connectorTarget(connector) === connectorTarget(source)
    );
    if (same) {
      return { source, name: same.name, reuse: same.id };
    }
    const name = uniqueName(source.name, connectorNames);
    connectorNames.push(name);
    return { source, name, reuse: null };
  });

  const folders = new Set(installed.modFolders);
  const mods = pack.mods.map((source: PackMod) => {
    if (installed.identicalMods.includes(source.folder)) {
      return { source, folder: source.folder, reuse: true };
    }
    const folder = uniqueFolder(source.folder, folders);
    folders.add(folder);
    return { source, folder, reuse: false };
  });

  return { bots, skills, connectors, mods };
}

const renamed = (from: string, to: string) => (from === to ? null : from);

export function previewOf(pack: Pack, plan: ImportPlan): PackPreview {
  return {
    exportedAt: pack.exportedAt,
    team: pack.team ? { repo: pack.team.repo } : null,
    bots: plan.bots.map(({ source, name, lead }) => ({
      name,
      lead,
      renamedFrom: renamed(source.name, name),
      role: source.role,
      mark: source.mark,
      instructions: source.instructions,
      model: source.model ?? null,
      homeFolder: source.workspace === "home",
      routines: source.routines.map(({ name: routine, cron, enabled }) => ({
        name: routine,
        cron,
        enabled,
      })),
      memories: source.memories?.length ?? 0,
      connectors: source.connectors,
    })),
    skills: plan.skills.map(({ source, name, reuse }) => ({
      name,
      renamedFrom: renamed(source.name, name),
      description: source.description,
      reused: reuse !== null,
    })),
    connectors: plan.connectors.map(({ source, name, reuse }) => ({
      key: source.name,
      name,
      description: source.description,
      target: connectorTarget(source),
      reused: reuse !== null,
      // Yours already has its secrets.
      secrets: reuse === null ? source.secrets : [],
    })),
    mods: plan.mods.map(({ source, folder, reuse }) => ({
      folder,
      renamedFrom: renamed(source.folder, folder),
      name: source.name,
      description: source.description,
      files: source.files.length,
      reused: reuse,
    })),
  };
}
