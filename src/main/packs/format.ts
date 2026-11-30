import { z } from "zod";
import { folderError } from "@/mods/definitions";
import { placeholdersIn, SECRET_ID } from "@/packs/secrets";
import { nextRun } from "@/scheduler";
import { isFirstLook, readMark } from "@/shared/marks";
import type { Mark } from "@/shared/types";
import { EFFORTS, PROVIDERS } from "@/shared/types";

// A bot pack (.ngbbot) is one pretty-printed JSON file holding one or more
// bots, so people share teammates the way they share dotfiles. README.md
// ("Bot packs") shows a whole file. Secrets never travel: each {{secret:<id>}}
// in a connector is listed in its `secrets`, and the importer is asked for it.
// A team pack (a repo's chief and its teammates) has `team`, and `{repo}`
// in its bots' text stands for whichever repo it joins. A newer app that
// changes the shape bumps `version`; this one refuses versions it doesn't know.
// Version 2 brought eyes and more colors and shapes (packVersion).

export const PACK_FORMAT = "not-grok-bot.pack";
export const PACK_VERSION = 2;
/** What stands for a team's repo in its pack's text. */
export const REPO_PLACEHOLDER = "{repo}";

/** A file bigger than this is left out of a pack rather than bloating it. */
export const MAX_MOD_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_MOD_FILES = 500;
const MAX_PATH = 240;

const text = z.string().max(200_000);
const name = z.string().trim().min(1).max(120);
const nonEmpty = z.string().min(1).max(4000);

/**
 * A look by name. One from a newer app (a color, shape or eyes this one
 * doesn't have, or a field it doesn't know) becomes a look this app can draw
 * rather than failing the pack.
 */
const lookName = z.string().min(1).max(40);
const mark = z
  .object({ color: lookName, shape: lookName, eyes: lookName.optional() })
  .transform(readMark);

const model = z.strictObject({
  provider: z.enum(PROVIDERS),
  model: nonEmpty,
  effort: z.enum(EFFORTS).optional(),
});

/** A schedule the app can run, checked the way saving a routine checks it. */
const cron = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (value) => {
      try {
        nextRun(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: "isn't a schedule the app can run (5-field cron)" }
  );

const routine = z.strictObject({
  name,
  cron,
  instructions: text,
  enabled: z.boolean(),
  /** What it noted for its next run; only in packs that bring what the bot remembers. */
  notes: text.optional(),
});

const bot = z.strictObject({
  name,
  role: z.string().max(200),
  instructions: text,
  mark,
  model: model.optional(),
  /** It works in the app's home folder (theme.css and mods), like the Modder. */
  workspace: z.literal("home").optional(),
  routines: z.array(routine).max(100),
  /** The names of the pack's connectors it uses. */
  connectors: z.array(name).max(100),
  memories: z.array(text).max(2000).optional(),
});

const secret = z.strictObject({
  id: z.string().regex(SECRET_ID),
  /** What the importer is asked for, e.g. "The Authorization header". */
  label: z.string().min(1).max(300),
});

const connectorFields = {
  name,
  description: z.string().max(2000),
  secrets: z.array(secret).max(100),
};
const connector = z.discriminatedUnion("kind", [
  z.strictObject({
    ...connectorFields,
    kind: z.literal("http"),
    url: nonEmpty,
    headers: z.record(z.string(), z.string().max(8000)),
  }),
  z.strictObject({
    ...connectorFields,
    kind: z.literal("stdio"),
    command: nonEmpty,
    args: z.array(z.string().max(8000)).max(200),
    env: z.record(z.string(), z.string().max(8000)),
  }),
]);

const skill = z.strictObject({
  name,
  description: z.string().max(4000),
  body: text,
});

/** mods/<folder>/<path>: plain names only, nothing hidden, nothing the app writes itself. */
const modPath = z
  .string()
  .min(1)
  .max(MAX_PATH)
  .refine(
    (path) => {
      const parts = path.split("/");
      return (
        path !== "status.json" &&
        parts.every(
          (part) =>
            part !== "" &&
            !part.startsWith(".") &&
            part !== "node_modules" &&
            !part.includes("\\")
        )
      );
    },
    {
      message:
        "must be a relative path of plain names (no .., hidden files, node_modules or status.json)",
    }
  );

const modFile = z.union([
  z.strictObject({ path: modPath, text: z.string() }),
  z.strictObject({ path: modPath, base64: z.base64() }),
]);

const mod = z.strictObject({
  folder: z.string().refine((folder) => folderError(folder) === null, {
    message:
      "can only have lowercase letters, digits, - and _ (at most 32 characters)",
  }),
  name,
  description: z.string().max(2000),
  files: z.array(modFile).min(1).max(MAX_MOD_FILES),
});

const duplicates = (values: string[]) =>
  values.filter(
    (value, index) =>
      values.findIndex(
        (other) => other.toLowerCase() === value.toLowerCase()
      ) !== index
  );

const pack = z
  .strictObject({
    format: z.literal(PACK_FORMAT),
    version: z.int().min(1).max(PACK_VERSION),
    exportedAt: z.iso.datetime(),
    app: z.string().max(100),
    /** A repo's team: `lead` names its chief among the bots; `repo` is the repo it was shared from. */
    team: z.strictObject({ repo: name, lead: name }).optional(),
    bots: z.array(bot).min(1).max(50),
    skills: z.array(skill).max(500),
    connectors: z.array(connector).max(100),
    mods: z.array(mod).max(50),
  })
  // What the shapes alone can't say: names line up, and every placeholder is explained.
  .superRefine((value, context) => {
    const issue = (path: (string | number)[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    const connectorNames = value.connectors.map((entry) => entry.name);
    for (const repeated of duplicates(connectorNames)) {
      issue(["connectors"], `two connectors are named "${repeated}"`);
    }
    for (const repeated of duplicates(value.bots.map((entry) => entry.name))) {
      issue(["bots"], `two bots are named "${repeated}"`);
    }
    for (const repeated of duplicates(
      value.mods.map((entry) => entry.folder)
    )) {
      issue(["mods"], `two mods are in the folder "${repeated}"`);
    }
    if (
      value.team &&
      !value.bots.some((entry) => entry.name === value.team?.lead)
    ) {
      issue(
        ["team", "lead"],
        `names "${value.team.lead}", who isn't in the pack`
      );
    }
    for (const [index, entry] of value.bots.entries()) {
      for (const used of entry.connectors) {
        if (!connectorNames.includes(used)) {
          issue(
            ["bots", index, "connectors"],
            `uses a connector "${used}" that isn't in the pack`
          );
        }
      }
    }
    for (const [index, entry] of value.connectors.entries()) {
      const declared = new Set(entry.secrets.map((listed) => listed.id));
      const values =
        entry.kind === "http"
          ? [entry.url, ...Object.values(entry.headers)]
          : [entry.command, ...entry.args, ...Object.values(entry.env)];
      for (const id of values.flatMap(placeholdersIn)) {
        if (!declared.has(id)) {
          issue(
            ["connectors", index, "secrets"],
            `{{secret:${id}}} isn't listed in its secrets`
          );
        }
      }
    }
    for (const [index, entry] of value.mods.entries()) {
      for (const repeated of duplicates(entry.files.map((file) => file.path))) {
        issue(["mods", index, "files"], `"${repeated}" is in it twice`);
      }
    }
  });

export type Pack = z.infer<typeof pack>;
export type PackBot = Pack["bots"][number];
export type PackRoutine = PackBot["routines"][number];
export type PackConnector = Pack["connectors"][number];
export type PackSkill = Pack["skills"][number];
export type PackMod = Pack["mods"][number];
export type PackModFile = PackMod["files"][number];

/** An issue's path as people write it: bots[0].mark.color. */
const where = (path: PropertyKey[]) =>
  path.reduce<string>((at, part) => {
    if (typeof part === "number") {
      return `${at}[${part}]`;
    }
    return at ? `${at}.${String(part)}` : String(part);
  }, "") || "the pack";

/**
 * The oldest version that can read a pack of these bots. Version 1 apps can't
 * draw this one's newer looks and refuse them, so a pack only claims 2 when a
 * bot needs it: then an older app asks to be updated instead of calling it damaged.
 */
export const packVersion = (bots: readonly { mark: Mark }[]) =>
  bots.every((entry) => isFirstLook(entry.mark)) ? 1 : PACK_VERSION;

/** Reads a .ngbbot file's text, or says plainly what's wrong with it. */
export function parsePack(
  source: string
): { ok: true; pack: Pack } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch {
    return {
      ok: false,
      error: "This isn't a bot pack: the file isn't valid JSON.",
    };
  }
  const header = z
    .looseObject({ format: z.string(), version: z.number() })
    .safeParse(data);
  if (!header.success || header.data.format !== PACK_FORMAT) {
    return { ok: false, error: "This file isn't a Not Grok Bot bot pack." };
  }
  if (header.data.version > PACK_VERSION) {
    return {
      ok: false,
      error: `This pack was made by a newer Not Grok Bot (pack version ${header.data.version}). Update the app to import it.`,
    };
  }
  const parsed = pack.safeParse(data);
  if (!parsed.success) {
    const [first] = parsed.error.issues;
    const more = parsed.error.issues.length - 1;
    return {
      ok: false,
      error: `This pack is damaged: ${first ? `${where(first.path)} ${first.message}` : "it doesn't match the format"}${more > 0 ? ` (and ${more} more)` : ""}.`,
    };
  }
  return { ok: true, pack: parsed.data };
}

/** The file's text: pretty-printed with a trailing newline, so it diffs well. */
export const serializePack = (value: Pack) =>
  `${JSON.stringify(value, null, 2)}\n`;
