import { execFile } from "node:child_process";
import { constants, createReadStream, lstatSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  stat,
} from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type { FileRef, WorkspaceEntry } from "@/shared/types";

// A folder a bot works in: the shared computer, a project's repo, or a task's
// worktree. Every path (relative, or absolute inside the root) is checked
// against where it really leads, symlinks included, so nothing reaches the rest
// of the Mac. Writes never touch .git or the folder git runs hooks from (a
// repo's core.hooksPath, such as .githooks or .husky), where a file would become
// code that runs on the next commit.
// A repo is someone else's content, so its links are walked one by one rather
// than trusted, and the file is then opened at exactly the place that was checked.

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};
/** Text beyond this is left unread; nobody needs more of a log in a chat. */
const TEXT_READ_BYTES = 2 * 1024 * 1024;
const IMAGE_READ_BYTES = 20 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8000;
/** macOS's ELOOP limit; a longer chain is a loop. */
const MAX_LINKS = 32;

/**
 * macOS's O_NOFOLLOW_ANY: the open fails if any part of the path is a symlink.
 * Opening a path that was already walked link-free means a link swapped in
 * after the check makes the open fail instead of redirecting it.
 */
const NO_LINKS =
  process.platform === "darwin" ? 0x20_00_00_00 : constants.O_NOFOLLOW;
const { O_CREAT, O_EXCL, O_NONBLOCK, O_RDONLY, O_RDWR, O_TRUNC, O_WRONLY } =
  constants;

// What git itself treats as ".git" on a Mac: any case, and on HFS+ also with
// the zero-width characters that filesystem ignores in names.
const HFS_IGNORABLE = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu;
const isGitName = (name: string) =>
  name.replace(HFS_IGNORABLE, "").toLowerCase() === ".git";
/** A path as a Mac's volume compares it: any case, HFS+ ignorables dropped. */
const folded = (path: string) => path.replace(HFS_IGNORABLE, "").toLowerCase();

/** Git's settings from the launch environment (GIT_DIR and the like) would point it at another repo. */
const gitEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))
  );

/**
 * Where git runs hooks from for a folder: core.hooksPath when it's set, else
 * .git/hooks. Null outside a repo (or without git), where no hooks run.
 */
function hooksFolder(folder: string): Promise<string | null> {
  return new Promise((done) => {
    execFile(
      "git",
      [
        "-C",
        folder,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "hooks",
      ],
      { env: gitEnv(), timeout: 10_000 },
      (error, stdout) => done(error ? null : stdout.trim() || null)
    );
  });
}

/** Whether anything is at a path, a dangling symlink included (existsSync follows links). */
function taken(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** "notes.txt" becomes "notes 2.txt" when the name is taken, like the Finder does. */
export function uniquePath(path: string): string {
  if (!taken(path)) {
    return path;
  }
  const extension = extname(path);
  const stem = path.slice(0, path.length - extension.length);
  for (let n = 2; ; n++) {
    const candidate = `${stem} ${n}${extension}`;
    if (!taken(candidate)) {
      return candidate;
    }
  }
}

const isInside = (parent: string, child: string) =>
  child === parent || child.startsWith(parent + sep);

const errorCode = (error: unknown) => (error as { code?: string } | null)?.code;

/**
 * Where `parts` lead from the link-free folder `current`, the way the kernel
 * would walk them. A symlink is read rather than resolved, so a dangling one
 * leads to its target instead of passing for a missing file. The first part
 * that doesn't exist begins what a write would create, so the rest is kept as is.
 */
async function follow(
  current: string,
  parts: readonly string[],
  links = 0
): Promise<string> {
  const [name, ...rest] = parts;
  if (name === undefined) {
    return current;
  }
  if (name === "" || name === ".") {
    return follow(current, rest, links);
  }
  if (name === "..") {
    return follow(dirname(current), rest, links);
  }
  const next = join(current, name);
  const info = await lstat(next).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  });
  if (!info) {
    return join(next, ...rest);
  }
  if (!info.isSymbolicLink()) {
    return follow(next, rest, links);
  }
  if (links >= MAX_LINKS) {
    throw new Error(`"${next}" is a symlink loop.`);
  }
  const target = await readlink(next);
  return follow(
    isAbsolute(target) ? sep : current,
    [...target.split(sep), ...rest],
    links + 1
  );
}

/**
 * Opens a checked, link-free path, and only if it's a regular file: never a
 * FIFO or device, which could hang (O_NONBLOCK keeps the open itself from waiting).
 */
async function openFile(real: string, ...flags: number[]) {
  const mode = [NO_LINKS, O_NONBLOCK, ...flags].reduce(
    // biome-ignore lint/suspicious/noBitwiseOperators: open(2) flags are a bit mask.
    (all, flag) => all | flag
  );
  const handle = await open(real, mode, 0o666);
  const info = await handle.stat();
  if (!info.isFile()) {
    await handle.close();
    throw new Error(`${basename(real)} isn't a regular file.`);
  }
  return { handle, size: info.size };
}

/** Reads up to `limit` bytes from the start of an open file. */
async function readHead(handle: FileHandle, size: number, limit: number) {
  const length = Math.min(size, limit);
  const buffer = Buffer.alloc(length);
  await handle.read(buffer, 0, length, 0);
  return { bytes: buffer, truncated: size > limit };
}

/** The text of an open file, or null when it looks binary. */
async function readText(handle: FileHandle, size: number) {
  const { bytes, truncated } = await readHead(handle, size, TEXT_READ_BYTES);
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return null;
  }
  return { text: bytes.toString("utf8"), truncated };
}

const fileRef = (absolute: string, size: number): FileRef => ({
  path: absolute,
  name: basename(absolute),
  size,
});

export function createWorkspace(root: string) {
  const contains = (absolute: string) => isInside(root, absolute);

  /** The lexical check: a path written inside the root. Used to name things, not to touch them. */
  const resolvePath = (path: string) => {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
    if (!contains(absolute)) {
      throw new Error(`"${path}" is outside the workspace.`);
    }
    return absolute;
  };

  /**
   * The real check, before any read or write: where the path leads, links
   * followed, must still be inside the root's real location. `absolute` is the
   * path as the bot wrote it (for naming), `real` is the link-free place to open.
   */
  async function locate(path: string) {
    const absolute = resolvePath(path);
    const realRoot = await realpath(root).catch(() => resolve(root));
    const real = await follow(realRoot, relative(root, absolute).split(sep));
    if (!isInside(realRoot, real)) {
      throw new Error(`"${path}" leads outside the workspace.`);
    }
    return { absolute, real, inside: relative(realRoot, real) };
  }

  /**
   * The folders a write must stay out of besides .git: where git runs hooks
   * from, by their real location. Husky 9 hooks (core.hooksPath .husky/_) run
   * the scripts in .husky itself, so that whole folder counts.
   */
  async function hookFolders() {
    const hooks = await hooksFolder(root);
    if (!hooks) {
      return [];
    }
    const real = await follow(sep, hooks.split(sep));
    const husky =
      basename(real) === "_" && basename(dirname(real)) === ".husky";
    return [husky ? dirname(real) : real].map(folded);
  }

  /** `locate`, and the destination isn't in .git or the hooks folder under any name, alias or case. */
  async function locateWritable(path: string) {
    // The root is the app's own folder; it has to exist for its real location to be known.
    await mkdir(root, { recursive: true });
    const place = await locate(path);
    if (place.inside.split(sep).some(isGitName)) {
      throw new Error("Bots can't write inside .git.");
    }
    const destination = folded(place.real);
    if ((await hookFolders()).some((hooks) => isInside(hooks, destination))) {
      throw new Error("Bots can't write git hooks.");
    }
    return place;
  }

  // Writes to one file (by its real location, so an alias shares the lock)
  // happen one at a time, so concurrent edits can't clobber each other.
  const locks = new Map<string, Promise<unknown>>();
  function withLock<T>(real: string, work: () => Promise<T>): Promise<T> {
    const previous = locks.get(real) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.catch(() => undefined);
    locks.set(real, settled);
    void settled.then(() => {
      if (locks.get(real) === settled) {
        locks.delete(real);
      }
    });
    return next;
  }

  return {
    root,
    resolvePath,
    contains,

    async ensure() {
      await mkdir(root, { recursive: true });
    },

    async list(dir = ""): Promise<WorkspaceEntry[]> {
      const { absolute, real } = await locate(dir);
      const names = await readdir(real, { withFileTypes: true }).catch(
        () => []
      );
      // One broken link (or a file deleted mid-listing) shouldn't hide the rest.
      const settled = await Promise.allSettled(
        names
          .filter((entry) => !entry.name.startsWith("."))
          .map(async (entry) => {
            const info = await stat(join(real, entry.name));
            return {
              path: join(absolute, entry.name),
              name: entry.name,
              dir: info.isDirectory(),
              size: info.size,
              modifiedAt: info.mtimeMs,
            };
          })
      );
      return settled
        .flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : []
        )
        .sort(
          (a, b) =>
            Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)
        );
    },

    async read(path: string) {
      const { absolute, real } = await locate(path);
      const { handle, size } = await openFile(real, O_RDONLY);
      try {
        const mediaType = IMAGE_TYPES[extname(absolute).toLowerCase()];
        if (mediaType) {
          const { bytes, truncated } = await readHead(
            handle,
            size,
            IMAGE_READ_BYTES
          );
          return truncated
            ? ({ kind: "binary" } as const)
            : ({ kind: "image", mediaType, bytes } as const);
        }
        const text = await readText(handle, size);
        return text
          ? ({ kind: "text", ...text } as const)
          : ({ kind: "binary" } as const);
      } finally {
        await handle.close();
      }
    },

    async write(path: string, content: string) {
      const { absolute, real } = await locateWritable(path);
      return withLock(real, async () => {
        await mkdir(dirname(real), { recursive: true });
        const { handle } = await openFile(real, O_WRONLY, O_CREAT, O_TRUNC);
        try {
          await handle.writeFile(content);
          return fileRef(absolute, (await handle.stat()).size);
        } finally {
          await handle.close();
        }
      });
    },

    /**
     * Replaces one exact snippet, under the file's lock so a parallel edit can't
     * be lost. One open file is read and rewritten, so the text checked is the text replaced.
     */
    async edit(path: string, oldText: string, newText: string) {
      const { absolute, real } = await locateWritable(path);
      return withLock(real, async () => {
        const { handle, size } = await openFile(real, O_RDWR);
        try {
          const current = await readText(handle, size);
          if (!current || current.truncated) {
            return {
              ok: false as const,
              reason: `${path} isn't a text file small enough to edit.`,
            };
          }
          const count = current.text.split(oldText).length - 1;
          if (count !== 1) {
            return {
              ok: false as const,
              reason:
                count === 0
                  ? "old_text wasn't found. Read the file again and copy the snippet exactly."
                  : `old_text appears ${count} times. Include more surrounding lines so it's unique.`,
            };
          }
          const next = Buffer.from(
            current.text.replace(oldText, () => newText)
          );
          await handle.truncate(0);
          await handle.write(next, 0, next.length, 0);
          return { ok: true as const, file: fileRef(absolute, next.length) };
        } finally {
          await handle.close();
        }
      });
    },

    async ref(path: string) {
      const { absolute, real } = await locate(path);
      return fileRef(absolute, (await stat(real)).size);
    },

    /** Copies a file the user attached into `uploads/` so bots can open it. */
    async importFile(source: string) {
      if (!isAbsolute(source)) {
        throw new Error("Attachments must be absolute paths.");
      }
      const folder = await locateWritable("uploads");
      await mkdir(folder.real, { recursive: true });
      const name = basename(uniquePath(join(folder.real, basename(source))));
      // O_EXCL: a name that turned up since uniquePath looked is never overwritten.
      const { handle } = await openFile(
        join(folder.real, name),
        O_WRONLY,
        O_CREAT,
        O_EXCL
      );
      try {
        await handle.writeFile(createReadStream(source));
        return fileRef(join(folder.absolute, name), (await handle.stat()).size);
      } finally {
        await handle.close();
      }
    },
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;
