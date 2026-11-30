import type { Pack, PackConnector, PackModFile } from "@/packs/format";
import {
  MAX_MOD_FILE_BYTES,
  MAX_MOD_FILES,
  PACK_FORMAT,
  packVersion,
  REPO_PLACEHOLDER,
} from "@/packs/format";
import { scrubConnector, scrubText } from "@/packs/secrets";
import { readMark } from "@/shared/marks";
import type { Bot, Connector, Memory, Routine, Skill } from "@/shared/types";

// Puts bots into a pack: who they are, how they think, their routines, the
// skills and connectors they use and the mods they rely on. Pure, so what
// leaves the Mac is tested without Electron. Secrets are scrubbed on the way.

export type ModSource = {
  folder: string;
  name: string;
  description: string;
  /** Paths are relative to the mod's folder, with / between parts. `bytes` is null for a file too big to read in. */
  files: { path: string; bytes: Uint8Array | null }[];
};

export type PackSource = {
  bots: { bot: Bot; routines: Routine[]; memories: Memory[] }[];
  skills: Skill[];
  /** The team's connectors; the pack takes the ones its bots use. */
  connectors: Connector[];
  mods: ModSource[];
  /** "Include what it remembers": memories, and the notes routines keep for their next run. */
  includeMemories: boolean;
  /** Set when the bots are a repo's chief (`leadId`) and its teammates. */
  team?: { repo: string; leadId: string };
  app: string;
  now: Date;
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Text when the bytes are UTF-8 without NULs; binary files travel as base64. */
function asText(bytes: Uint8Array) {
  try {
    const decoded = utf8.decode(bytes);
    return decoded.includes("\u0000") ? null : decoded;
  } catch {
    return null;
  }
}

const uniqueName = (wanted: string, taken: Set<string>) => {
  let candidate = wanted;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    candidate = `${wanted} ${n}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
};

const MEGABYTE = 1024 * 1024;

export function buildPack(source: PackSource): {
  pack: Pack;
  /** What was kept out, for the person sharing: secrets and files too big to carry. */
  leftOut: string[];
} {
  const leftOut: string[] = [];
  const { team } = source;
  // A team's text names its repo as {repo}, so it fits whichever repo it joins.
  const own = (value: string) =>
    team ? withRepoPlaceholder(value, team.repo) : value;
  const clean = (value: string, where: string) => {
    const scrubbed = scrubText(own(value));
    if (scrubbed.count > 0) {
      leftOut.push(
        `${scrubbed.count === 1 ? "A token" : `${scrubbed.count} tokens`} in ${where}`
      );
    }
    return scrubbed.text;
  };

  const usedIds = new Set(source.bots.flatMap(({ bot }) => bot.connectorIds));
  const taken = new Set<string>();
  const connectors = source.connectors
    .filter((connector) => usedIds.has(connector.id))
    .map((connector) => {
      const scrubbed = scrubConnector(connector);
      for (const secret of scrubbed.secrets) {
        leftOut.push(`${secret.label} of the ${connector.name} connector`);
      }
      const entry: PackConnector = {
        ...scrubbed.connector,
        name: uniqueName(connector.name, taken),
        secrets: scrubbed.secrets,
      };
      return { id: connector.id, entry };
    });

  const bots = source.bots.map(({ bot, routines, memories }) => ({
    name: own(bot.name),
    role: own(bot.role),
    instructions: clean(bot.instructions, `${bot.name}'s instructions`),
    // As stored (slanted eyes unset), and only looks this app knows.
    mark: readMark(bot.mark),
    ...(bot.model ? { model: bot.model } : {}),
    ...(bot.workspace ? { workspace: bot.workspace } : {}),
    routines: routines.map((routine) => ({
      name: own(routine.name),
      cron: routine.cron,
      instructions: clean(
        routine.instructions,
        `the "${routine.name}" routine`
      ),
      enabled: routine.enabled,
      ...(source.includeMemories && routine.state
        ? {
            notes: clean(
              routine.state,
              `the "${routine.name}" routine's notes`
            ),
          }
        : {}),
    })),
    connectors: connectors
      .filter(({ id }) => bot.connectorIds.includes(id))
      .map(({ entry }) => entry.name),
    ...(source.includeMemories
      ? {
          memories: memories.map((memory) =>
            clean(memory.text, `what ${bot.name} remembers`)
          ),
        }
      : {}),
  }));

  const skills = source.skills.map((skill) => ({
    name: skill.name,
    description: clean(skill.description, `the ${skill.name} skill`),
    body: clean(skill.body, `the ${skill.name} skill`),
  }));

  const mods = source.mods.flatMap((mod) => {
    // Half a mod doesn't run, so one too big to carry stays behind whole.
    if (mod.files.length > MAX_MOD_FILES) {
      leftOut.push(
        `The ${mod.name} mod, which has over ${MAX_MOD_FILES} files`
      );
      return [];
    }
    const files = mod.files.flatMap((file): PackModFile[] => {
      const where = `${mod.folder}/${file.path}`;
      if (file.bytes === null || file.bytes.byteLength > MAX_MOD_FILE_BYTES) {
        leftOut.push(
          `${where}, which is over ${MAX_MOD_FILE_BYTES / MEGABYTE} MB`
        );
        return [];
      }
      const decoded = asText(file.bytes);
      return decoded === null
        ? [
            {
              path: file.path,
              base64: Buffer.from(file.bytes).toString("base64"),
            },
          ]
        : [{ path: file.path, text: clean(decoded, where) }];
    });
    return files.length > 0
      ? [
          {
            folder: mod.folder,
            name: mod.name,
            description: mod.description,
            files,
          },
        ]
      : [];
  });

  return {
    pack: {
      format: PACK_FORMAT,
      version: packVersion(bots),
      exportedAt: source.now.toISOString(),
      app: source.app,
      ...(team
        ? {
            team: {
              repo: team.repo,
              lead: own(
                source.bots.find(({ bot }) => bot.id === team.leadId)?.bot
                  .name ?? ""
              ),
            },
          }
        : {}),
      bots,
      skills,
      connectors: connectors.map(({ entry }) => entry),
      mods,
    },
    leftOut,
  };
}

const ESCAPE = /[.*+?^${}()|[\]\\]/gu;

/** `repo` as a name of its own (not inside acme-web or acmes) becomes {repo}. */
export function withRepoPlaceholder(text: string, repo: string) {
  if (!repo.trim()) {
    return text;
  }
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_-])${repo.replace(ESCAPE, "\\$&")}(?![\\p{L}\\p{N}_-])`,
    "gu"
  );
  return text.replace(pattern, REPO_PLACEHOLDER);
}

/** Whether any of the texts names `name` as a whole word (or phrase), ignoring case. */
export const mentions = (texts: readonly string[], name: string) => {
  if (!name.trim()) {
    return false;
  }
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}_])${name.trim().replace(ESCAPE, "\\$&")}($|[^\\p{L}\\p{N}_])`,
    "iu"
  );
  return texts.some((text) => pattern.test(text));
};

/** What a bot's own words point at: its instructions and its routines'. */
export const ownWords = (bot: Bot, routines: Routine[]) => [
  bot.instructions,
  ...routines.flatMap((routine) => [routine.name, routine.instructions]),
];

/** A file name for the save dialog, like "Deal Scout.ngbbot". */
export const packFileName = (title: string) =>
  `${title.replace(/[/\\:*?"<>|]+/gu, "-").trim() || "Bot"}.ngbbot`;
