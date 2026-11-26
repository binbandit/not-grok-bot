import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Workspace } from "@/computer/workspace";
import { createWorkspace } from "@/computer/workspace";
import { folderError } from "@/mods/definitions";
import type { FileRef } from "@/shared/types";

// Mod code runs the moment it's saved, and theme.css restyles the window the
// same way (enough to disguise an approval card). So bots never write either
// directly: what the Modder writes under mods/ or to theme.css lands in a
// draft outside every bot's folder, and loads only when the human approves
// that exact version. Bots read their drafts back as if saved; every other
// bot is refused. Edits the person makes in their own editor apply at once.

export const THEME = "theme.css";

/** Where in the home folder a write would land: its draft key and the mod (or theme.css) it changes. */
type Spot = { key: string; target: string };

export type DraftFile = {
  /** Inside the mod's folder (`main.js`), or `theme.css`. */
  path: string;
  /** Relative to the home folder: `mods/dice/main.js` or `theme.css`. */
  key: string;
  text: string;
  /** What's there now, or null for a new file. */
  before: string | null;
};

/** One mod's (or theme.css's) draft, as read at one moment: exactly what a card shows and a load writes. */
export type Draft = { target: string; files: DraftFile[] };

type Saved = FileRef & { draft: boolean };

/** A bot's own folder as its file tools see it: drafts in place of the mod files they changed. */
export type BotFiles = Omit<Workspace, "write" | "edit"> & {
  write: (path: string, content: string) => Promise<Saved>;
  edit: (
    path: string,
    oldText: string,
    newText: string
  ) => Promise<{ ok: true; file: Saved } | { ok: false; reason: string }>;
};

const isInside = (parent: string, child: string) =>
  child === parent || child.startsWith(parent + sep);

const errorCode = (error: unknown) => (error as { code?: string } | null)?.code;

const missing = (error: unknown) => {
  if (errorCode(error) === "ENOENT") {
    return null;
  }
  throw error;
};

/** Where a path really leads: its deepest existing part with links followed, plus the rest. */
async function realLocation(
  path: string,
  rest: string[] = []
): Promise<string> {
  try {
    return join(await realpath(path), ...rest);
  } catch (error) {
    const parent = dirname(path);
    if (errorCode(error) !== "ENOENT" || parent === path) {
      throw error;
    }
    // A link to something that doesn't exist yet would be written through, to wherever it points.
    if (await lstat(path).catch(() => null)) {
      throw new Error(
        `${basename(path)} links to something that isn't there.`,
        {
          cause: error,
        }
      );
    }
    return realLocation(parent, [basename(path), ...rest]);
  }
}

/** The spot a path inside the home folder names, if it's mod code or theme.css. */
function spotIn(rel: string): Spot | null {
  const [first = "", folder, ...rest] = rel.split(sep);
  if (rel.split(sep).length === 1 && first.toLowerCase() === THEME) {
    return { key: THEME, target: THEME };
  }
  if (first.toLowerCase() !== "mods") {
    return null;
  }
  if (!folder || rest.length === 0) {
    throw new Error(
      "A mod is a folder: write mods/<name>/mod.json, main.js or ui.js."
    );
  }
  const named = folderError(folder);
  if (named) {
    throw new Error(named);
  }
  return { key: ["mods", folder, ...rest].join("/"), target: folder };
}

export function createDrafts({ home, dir }: { home: string; dir: string }) {
  const modsDir = join(home, "mods");
  // Drafts are files like any bot's, with the same limits on what a path may reach.
  const space = createWorkspace(dir);

  /**
   * Whether writing `absolute` would change mod code or theme.css: by its
   * spelling, by where its links lead, or because a mod's folder (or
   * theme.css) is itself a link to somewhere else, such as a dotfiles repo.
   */
  async function locate(absolute: string): Promise<Spot | null> {
    const real = await realLocation(absolute);
    const realHome = await realpath(home).catch(() => home);
    for (const [base, path] of [
      [home, absolute],
      [realHome, real],
    ] as const) {
      if (path !== base && isInside(base, path)) {
        const spot = spotIn(relative(base, path));
        if (spot) {
          return spot;
        }
      }
    }
    const realMods = await realpath(modsDir).catch(() => modsDir);
    if (real !== realMods && isInside(realMods, real)) {
      return spotIn(join("mods", relative(realMods, real)));
    }
    if (real === (await realpath(join(home, THEME)).catch(() => null))) {
      return { key: THEME, target: THEME };
    }
    const entries = await readdir(modsDir, { withFileTypes: true }).catch(
      () => []
    );
    for (const entry of entries.filter((each) => each.isSymbolicLink())) {
      // biome-ignore lint/performance/noAwaitInLoops: only linked folders, and the first match is the answer.
      const linked = await realpath(join(modsDir, entry.name)).catch(
        () => null
      );
      if (linked && isInside(linked, real)) {
        return spotIn(join("mods", entry.name, relative(linked, real)));
      }
    }
    return null;
  }

  const draftOf = (key: string) => join(dir, key);
  const exists = (path: string) =>
    lstat(path).then(
      () => true,
      () => false
    );

  /** The draft folder's entries merged over the live ones, for a folder under the home folder. */
  async function listWithDrafts(workspace: Workspace, path: string) {
    const live = await workspace.list(path);
    const absolute = workspace.resolvePath(path);
    if (!isInside(home, absolute)) {
      return live;
    }
    const [first = "", ...rest] = relative(home, absolute).split(sep);
    const key = [first.toLowerCase() === "mods" ? "mods" : first, ...rest]
      .filter(Boolean)
      .join(sep);
    if (key && key !== "mods" && !key.startsWith(`mods${sep}`)) {
      return live;
    }
    const drafted = await space.list(key).catch(() => []);
    const byName = new Map(live.map((entry) => [entry.name, entry]));
    for (const entry of drafted) {
      if (key === "" && !(entry.name === "mods" || entry.name === THEME)) {
        continue;
      }
      const shown = byName.get(entry.name);
      byName.set(entry.name, {
        ...entry,
        path: join(absolute, entry.name),
        dir: shown?.dir ?? entry.dir,
      });
    }
    return [...byName.values()].sort(
      (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)
    );
  }

  /**
   * What a bot's file tools work with. In the home folder (the Modder's),
   * mod code and theme.css are drafts; anywhere else they can't be written.
   */
  function view(workspace: Workspace): BotFiles {
    const drafting = workspace.root === home;
    const spotFor = (path: string) => locate(workspace.resolvePath(path));
    const refuse = (spot: Spot) =>
      new Error(
        spot.target === THEME
          ? "theme.css restyles the app, so only the Modder changes it, with the human's OK."
          : `mods/${spot.target} is a mod's code, so only the Modder changes it, with the human's OK.`
      );
    const saved = (path: string, file: FileRef): Saved => {
      const absolute = workspace.resolvePath(path);
      return {
        path: absolute,
        name: basename(absolute),
        size: file.size,
        draft: true,
      };
    };

    return {
      ...workspace,

      list: (path = "") =>
        drafting ? listWithDrafts(workspace, path) : workspace.list(path),

      async read(path) {
        const spot = drafting ? await spotFor(path).catch(() => null) : null;
        return spot && (await exists(draftOf(spot.key)))
          ? space.read(spot.key)
          : workspace.read(path);
      },

      async write(path, content) {
        const spot = await spotFor(path);
        if (!spot) {
          return { ...(await workspace.write(path, content)), draft: false };
        }
        if (!drafting) {
          throw refuse(spot);
        }
        await space.ensure();
        return saved(path, await space.write(spot.key, content));
      },

      async edit(path, oldText, newText) {
        const spot = await spotFor(path);
        if (!spot) {
          const result = await workspace.edit(path, oldText, newText);
          return result.ok
            ? { ok: true, file: { ...result.file, draft: false } }
            : result;
        }
        if (!drafting) {
          throw refuse(spot);
        }
        await space.ensure();
        if (!(await exists(draftOf(spot.key)))) {
          // The first edit starts the draft from what's there now. "wx" so a
          // parallel edit that started it first isn't overwritten.
          const live = await workspace.read(path);
          if (live.kind !== "text" || live.truncated) {
            return {
              ok: false,
              reason: `${path} isn't a text file small enough to edit.`,
            };
          }
          await mkdir(dirname(draftOf(spot.key)), { recursive: true });
          await writeFile(draftOf(spot.key), live.text, { flag: "wx" }).catch(
            (error: unknown) => {
              if (errorCode(error) !== "EEXIST") {
                throw error;
              }
            }
          );
        }
        const result = await space.edit(spot.key, oldText, newText);
        return result.ok
          ? { ok: true, file: saved(path, result.file) }
          : result;
      },
    };
  }

  const rootOf = (target: string) =>
    target === THEME ? THEME : join("mods", target);

  /** Removes a draft file if it still holds `text`, then any folders that left empty. */
  async function settle(file: DraftFile) {
    const path = draftOf(file.key);
    if ((await readFile(path, "utf8").catch(missing)) !== file.text) {
      return;
    }
    await rm(path, { force: true });
    for (
      let folder = dirname(path);
      folder !== dir && isInside(dir, folder);
      folder = dirname(folder)
    ) {
      // biome-ignore lint/performance/noAwaitInLoops: one folder at a time, innermost first.
      const removed = await rmdir(folder).then(
        () => true,
        () => false
      );
      if (!removed) {
        break;
      }
    }
  }

  return {
    view,
    locate,

    /** The draft of one mod (or of theme.css) as it is now, without files that match what's live. */
    async read(target: string): Promise<Draft> {
      const root = rootOf(target);
      const entries =
        target === THEME
          ? [THEME]
          : await readdir(draftOf(root), {
              recursive: true,
              withFileTypes: true,
            })
              .then((found) =>
                found
                  .filter((entry) => entry.isFile())
                  .map((entry) =>
                    relative(dir, join(entry.parentPath, entry.name))
                  )
              )
              .catch(() => []);
      const files: DraftFile[] = [];
      for (const key of entries.sort()) {
        // biome-ignore lint/performance/noAwaitInLoops: a mod is a handful of files.
        const text = await readFile(draftOf(key), "utf8").catch(missing);
        if (text === null) {
          continue;
        }
        const before = await readFile(join(home, key), "utf8").catch(missing);
        const file = {
          path: target === THEME ? THEME : relative(root, key),
          key,
          text,
          before,
        };
        if (text === before) {
          await settle(file);
          continue;
        }
        files.push(file);
      }
      return { target, files };
    },

    /** Writes exactly the draft as read (what the human approved) into the home folder. */
    async promote(draft: Draft) {
      for (const file of draft.files) {
        const live = join(home, file.key);
        // biome-ignore lint/performance/noAwaitInLoops: written one by one, in order.
        await mkdir(dirname(live), { recursive: true });
        await writeFile(live, file.text);
      }
      await Promise.all(draft.files.map(settle));
    },

    /** Drops the draft as read. A file changed since then stays a draft. */
    discard: (draft: Draft) => Promise.all(draft.files.map(settle)),

    /** Where a draft's files are, to open in the Finder. */
    pathOf: (target: string) => draftOf(rootOf(target)),
  };
}

export type Drafts = ReturnType<typeof createDrafts>;
