import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import type { HostSkillInfo, HostSkillsInfo } from "@/shared/api";

// Skills other agent tools installed on this Mac: Claude Code, Codex, Copilot
// and the like. The plan engines never load the human's own setup on their
// own, so these reach bots only once the human turns them on in Settings →
// Skills. A skill is a folder with a SKILL.md (YAML frontmatter with a name
// and a description, then Markdown), maybe with references/ and scripts/.

/** Where agent tools keep a person's skills, in their home folder. When two have the same name, the one found first is used. */
const SKILL_FOLDERS = [
  ".claude/skills",
  // Shared by Codex, Copilot CLI and OpenCode.
  ".agents/skills",
  ".codex/skills",
  ".copilot/skills",
  ".config/opencode/skills",
  ".cursor/skills",
  ".gemini/skills",
  ".factory/skills",
  ".pi/agent/skills",
];
/** Claude Code's list of installed plugins; a plugin's skills are in its skills/ folder. */
const CLAUDE_PLUGINS = ".claude/plugins/installed_plugins.json";
const SKILL_FILE = "SKILL.md";
/** Real skills and their references run to tens of kilobytes; past this one would flood a turn. */
const MAX_FILE_BYTES = 256 * 1024;
/** How long a scan serves turns before they look again: a burst of turns shares one, and a skill installed a minute ago still shows up. */
const FRESH_MS = 30_000;

const BOM = /^﻿/u;
const LINE_BREAK = /\r?\n/u;
const FIELD = /^(?<key>[\w-]+)\s*:(?:\s+(?<value>.*))?$/u;
const INDENTED = /^\s/u;
const BLOCK_HEADER = /^(?<style>[|>])[1-9+-]*(?:\s+#.*)?$/u;
/** The first line under a field with no value: a list item or a nested key. */
const NESTED = /^(?:-(?:\s|$)|[^\s:]+:(?:\s|$))/u;
const TRAILING_COMMENT = /\s+#.*$/u;
const LEADING_SPACE = /^\s*/u;
const SPACES = /\s+/gu;
const PATH_SEPARATOR = /[\\/]/u;

export type HostSkill = HostSkillInfo & {
  /** Its folder with links resolved: read_skill opens nothing outside it. */
  dir: string;
};
export type HostScan = {
  skills: HostSkill[];
  skipped: HostSkillsInfo["skipped"];
};

type Parsed = { name?: string; description: string; body: string };
type Problem = { error: string };

/** YAML's folding: lines join with a space, and an empty line keeps a line break. */
const fold = (lines: readonly string[]) =>
  lines
    .reduce((text, line) => {
      if (line === "") {
        return `${text}\n`;
      }
      return text === "" || text.endsWith("\n")
        ? `${text}${line}`
        : `${text} ${line}`;
    }, "")
    .trim();

/** A `|` (kept as written) or `>` (folded) block, from the lines indented under it. */
function blockScalar(folded: boolean, lines: readonly string[]) {
  const indent = Math.min(
    ...lines
      .filter((line) => line.trim())
      .map((line) => LEADING_SPACE.exec(line)?.[0].length ?? 0)
  );
  const text = lines.map((line) => line.slice(indent).trimEnd());
  return folded ? fold(text) : text.join("\n").trim();
}

const ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  '"': '"',
  "\\": "\\",
  "/": "/",
  " ": " ",
};

/** A '…' or "…" string, which may span lines; null when it never closes. */
function quoted(text: string): string | null {
  const [quote] = text;
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const char = text[i] ?? "";
    if (char === quote) {
      // In '…', a doubled quote is the quote itself.
      if (quote === "'" && text[i + 1] === "'") {
        out += "'";
        i++;
        continue;
      }
      return out;
    }
    if (quote === '"' && char === "\\") {
      const next = text[i + 1] ?? "";
      i++;
      if (next === "u" || next === "x") {
        const digits = next === "u" ? 4 : 2;
        const code = Number.parseInt(text.slice(i + 1, i + 1 + digits), 16);
        out += Number.isNaN(code) ? "" : String.fromCodePoint(code);
        i += digits;
      } else {
        out += ESCAPES[next] ?? next;
      }
      continue;
    }
    // A line break inside quotes folds to a space.
    out += char === "\n" ? " " : char;
  }
  return null;
}

/** A field's value as text, or null when it's something else (a list, a map, a string that never closes). */
function scalar(first: string, more: readonly string[]): string | null {
  const head = first.trim();
  const block = BLOCK_HEADER.exec(head);
  if (block) {
    return blockScalar(block.groups?.style === ">", more);
  }
  if (head.startsWith('"') || head.startsWith("'")) {
    return quoted([head, ...more.map((line) => line.trim())].join("\n"));
  }
  const rest = more.map((line) => line.trim());
  if (
    head.startsWith("[") ||
    head.startsWith("{") ||
    (head === "" && NESTED.test(rest.find(Boolean) ?? ""))
  ) {
    return null;
  }
  // A plain value may go on over indented lines; a # after a space starts a comment.
  return fold(
    [head, ...rest].map((line) =>
      line.startsWith("#") ? "" : line.replace(TRAILING_COMMENT, "")
    )
  );
}

/** The top-level fields of frontmatter; indented lines under a field belong to it. */
function readFields(lines: readonly string[]) {
  const fields = new Map<string, string | null>();
  let index = 0;
  while (index < lines.length) {
    const match = FIELD.exec(lines[index] ?? "");
    index++;
    if (!match?.groups?.key) {
      continue;
    }
    const start = index;
    while (
      index < lines.length &&
      ((lines[index] ?? "").trim() === "" || INDENTED.test(lines[index] ?? ""))
    ) {
      index++;
    }
    fields.set(
      match.groups.key,
      scalar(match.groups.value ?? "", lines.slice(start, index))
    );
  }
  return fields;
}

/**
 * What a SKILL.md says, or why it can't be used. Frontmatter is read for its
 * name and description only, so this takes just the YAML they're written in:
 * plain, quoted, `|` and `>` values. Other fields (metadata, lists) are skipped.
 */
export function parseSkill(text: string): Parsed | Problem {
  const lines = text.replace(BOM, "").split(LINE_BREAK);
  if (lines[0]?.trimEnd() !== "---") {
    return { error: "Its SKILL.md doesn't start with frontmatter (---)." };
  }
  const end = lines.findIndex(
    (line, index) =>
      index > 0 && (line.trimEnd() === "---" || line.trimEnd() === "...")
  );
  if (end === -1) {
    return { error: "Its frontmatter never ends (no closing ---)." };
  }
  const fields = readFields(lines.slice(1, end));
  const description = fields.get("description");
  if (description === undefined) {
    return { error: "Its SKILL.md has no description." };
  }
  if (description === null) {
    return { error: "Its description isn't plain text." };
  }
  const summary = description.replace(SPACES, " ").trim();
  if (!summary) {
    return { error: "Its description is empty." };
  }
  const name = fields.get("name")?.replace(SPACES, " ").trim();
  return {
    ...(name ? { name } : {}),
    description: summary,
    body: lines
      .slice(end + 1)
      .join("\n")
      .trim(),
  };
}

/**
 * The real path of `file` in a skill's folder, which must stay inside it: no
 * absolute paths, no `..`, and no links that lead out. The folder itself may
 * be a link (skills are often linked into several tools' folders).
 */
export async function fileInside(
  root: string,
  file: string
): Promise<{ path: string } | Problem> {
  if (
    isAbsolute(file) ||
    file.startsWith("~") ||
    file.split(PATH_SEPARATOR).includes("..")
  ) {
    return {
      error: `${file} isn't in the skill's folder. Give a path inside it, such as references/guide.md.`,
    };
  }
  try {
    const [inside, real] = await Promise.all([
      realpath(root),
      realpath(join(root, file)),
    ]);
    return real === inside || real.startsWith(`${inside}${sep}`)
      ? { path: real }
      : { error: `${file} links outside the skill's folder.` };
  } catch {
    return { error: `There's no ${file} in the skill's folder.` };
  }
}

/** A text file's contents, if it's small enough to hand a bot. */
async function readText(
  path: string,
  shown: string
): Promise<{ text: string } | Problem> {
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      return { error: `${shown} is a folder, not a file.` };
    }
    if (info.size > MAX_FILE_BYTES) {
      return { error: `${shown} is too big to load (over 256 KB).` };
    }
    const text = await readFile(path, "utf8");
    return text.includes("\0")
      ? { error: `${shown} isn't a text file.` }
      : { text };
  } catch {
    return { error: `${shown} can't be read.` };
  }
}

/** Read SKILL.md files by path, kept until the file changes, so a rescan reads only what's new. */
type SkillCache = Map<
  string,
  { mtimeMs: number; size: number; read: Omit<Parsed, "body"> | Problem }
>;

/** A folder's skill, a reason it can't be used, or null when it has no SKILL.md (so it isn't a skill). */
async function skillIn(dir: string, cache: SkillCache) {
  try {
    await stat(join(dir, SKILL_FILE));
  } catch {
    return null;
  }
  const file = await fileInside(dir, SKILL_FILE);
  if ("error" in file) {
    return { error: "Its SKILL.md links outside its folder." };
  }
  try {
    const { mtimeMs, size } = await stat(file.path);
    const cached = cache.get(file.path);
    if (cached?.mtimeMs === mtimeMs && cached.size === size) {
      return cached.read;
    }
    const text = await readText(file.path, SKILL_FILE);
    const parsed = "error" in text ? text : parseSkill(text.text);
    const read =
      "error" in parsed
        ? parsed
        : {
            ...(parsed.name ? { name: parsed.name } : {}),
            description: parsed.description,
          };
    cache.set(file.path, { mtimeMs, size, read });
    return read;
  } catch {
    return { error: "Its SKILL.md can't be read." };
  }
}

/** The folders in `dir` that could be skills. Hidden ones aren't the human's (Codex keeps its own in .system). */
async function foldersIn(dir: string) {
  try {
    return (await readdir(dir))
      .filter((name) => !name.startsWith("."))
      .toSorted()
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

const PLUGIN_INSTALL = z.object({ installPath: z.string() });
const PLUGIN_INSTALLS = z.union([z.array(PLUGIN_INSTALL), PLUGIN_INSTALL]);
const INSTALLED_PLUGINS = z.object({
  plugins: z.record(z.string(), z.unknown()),
});

/** The skills/ folder of every Claude Code plugin, by plugin name. A broken entry is skipped, not the rest. */
async function pluginSkillFolders(home: string) {
  let saved: unknown;
  try {
    saved = JSON.parse(await readFile(join(home, CLAUDE_PLUGINS), "utf8"));
  } catch {
    return [];
  }
  const installed = INSTALLED_PLUGINS.safeParse(saved);
  if (!installed.success) {
    return [];
  }
  return Object.entries(installed.data.plugins)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([, entry]) => {
      const installs = PLUGIN_INSTALLS.safeParse(entry);
      return installs.success ? [installs.data].flat() : [];
    })
    .filter(({ installPath }) => isAbsolute(installPath))
    .map(({ installPath }) => join(installPath, "skills"));
}

/** `path` with ~ for the home folder, the way the human would write it. */
const tilde = (home: string, path: string) =>
  path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;

/**
 * Every skill agent tools installed in `home`, in a stable order (where it
 * was found, then by folder name), so a bot's prompt only changes when a
 * skill does. Folders with a SKILL.md the app can't use come back as skipped.
 */
export async function findHostSkills(
  home: string,
  cache: SkillCache = new Map()
): Promise<HostScan> {
  const places = [
    ...SKILL_FOLDERS.map((folder) => join(home, folder)),
    ...(await pluginSkillFolders(home)),
  ];
  const paths = (await Promise.all(places.map(foldersIn))).flat();
  const resolved = await Promise.all(
    paths.map(async (path) => ({
      path,
      dir: await realpath(path).catch(() => null),
    }))
  );
  // One skill is often linked into several tools' folders: it's listed once, where it's found first.
  const seen = new Set<string>();
  const unique = resolved.flatMap(({ path, dir }) => {
    if (!dir || seen.has(dir)) {
      return [];
    }
    seen.add(dir);
    return [{ path, dir }];
  });
  const reads = await Promise.all(unique.map(({ dir }) => skillIn(dir, cache)));
  const names = new Set<string>();
  const scan: HostScan = { skills: [], skipped: [] };
  for (const [index, { path, dir }] of unique.entries()) {
    const read = reads[index];
    if (!read) {
      continue;
    }
    if ("error" in read) {
      scan.skipped.push({ path: tilde(home, path), reason: read.error });
      continue;
    }
    const name = read.name ?? basename(path);
    // A copy with the same name elsewhere adds nothing: bots load skills by name.
    if (names.has(name.toLowerCase())) {
      continue;
    }
    names.add(name.toLowerCase());
    scan.skills.push({
      name,
      description: read.description,
      path: tilde(home, path),
      dir,
    });
  }
  return scan;
}

/** The skills the human turned on, by name, as Settings keeps them. */
export function turnedOn(
  skills: readonly HostSkill[],
  names: readonly string[]
) {
  const on = new Set(names.map((name) => name.toLowerCase()));
  return skills.filter((skill) => on.has(skill.name.toLowerCase()));
}

/**
 * What read_skill hands a bot for a skill on this Mac: its instructions, with
 * where its folder is, or a file in that folder they point it at.
 */
export async function readHostSkill(skill: HostSkill, file?: string) {
  const wanted = file?.trim();
  const found = await fileInside(skill.dir, wanted || SKILL_FILE);
  if ("error" in found) {
    return found.error;
  }
  const read = await readText(found.path, wanted || SKILL_FILE);
  if ("error" in read) {
    return read.error;
  }
  if (wanted) {
    return read.text;
  }
  const parsed = parseSkill(read.text);
  if ("error" in parsed) {
    return `${skill.name} can't be loaded. ${parsed.error}`;
  }
  return `[${skill.name} lives in ${skill.dir}. Open a file it mentions with read_skill and its path in file (such as references/guide.md), and run its scripts with run_command.]\n\n${parsed.body}`;
}

/** Scans that stay fresh for a little while, sharing one read of each unchanged SKILL.md. */
export function createHostSkills(home: string, now: () => number = Date.now) {
  const cache: SkillCache = new Map();
  let last: { at: number; scan: Promise<HostScan> } | undefined;
  const rescan = () => {
    const scan = findHostSkills(home, cache);
    last = { at: now(), scan };
    return scan;
  };
  return {
    /** Looks again now, as Settings does when it opens. */
    rescan,
    /** The latest scan while it's fresh, else a new one: what each turn uses. */
    current: () => (last && now() - last.at < FRESH_MS ? last.scan : rescan()),
  };
}

/** This Mac's. The e2e tests point NGB_SKILLS_HOME at a throwaway folder, so they never see the human's own skills. */
export const hostSkills = createHostSkills(
  process.env.NGB_SKILLS_HOME || homedir()
);
