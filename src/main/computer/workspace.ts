import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  open,
  readdir,
  realpath,
  stat,
  writeFile,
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
// of the Mac. Writes never touch .git, where a hook would become code that runs.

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

/** "notes.txt" becomes "notes 2.txt" when the name is taken, like the Finder does. */
export function uniquePath(path: string): string {
  if (!existsSync(path)) {
    return path;
  }
  const extension = extname(path);
  const stem = path.slice(0, path.length - extension.length);
  for (let n = 2; ; n++) {
    const candidate = `${stem} ${n}${extension}`;
    if (!existsSync(candidate)) {
      return candidate;
    }
  }
}

const isInside = (parent: string, child: string) =>
  child === parent || child.startsWith(parent + sep);

const errorCode = (error: unknown) => (error as { code?: string } | null)?.code;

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
   * The real check, before any read or write: wherever the path's symlinks lead
   * must still be inside the root's real location. For a file that doesn't
   * exist yet, its deepest existing folder decides.
   */
  async function resolveReal(path: string) {
    const absolute = resolvePath(path);
    const realRoot = await realpath(root).catch(() => root);
    if (!isInside(realRoot, await realLocation(absolute))) {
      throw new Error(`"${path}" leads outside the workspace.`);
    }
    return absolute;
  }

  /** Where a path really points: its deepest existing part, with symlinks followed, plus the rest. */
  async function realLocation(probe: string, rest = ""): Promise<string> {
    try {
      const real = await realpath(probe);
      return rest ? join(real, rest) : real;
    } catch (error) {
      if (errorCode(error) !== "ENOENT" || probe === root) {
        throw error;
      }
      return realLocation(
        dirname(probe),
        rest ? join(basename(probe), rest) : basename(probe)
      );
    }
  }

  async function resolveWritable(path: string) {
    const absolute = await resolveReal(path);
    if (relative(root, absolute).split(sep).includes(".git")) {
      throw new Error("Bots can't write inside .git.");
    }
    return absolute;
  }

  // Writes to one file happen one at a time, so concurrent edits can't clobber each other.
  const locks = new Map<string, Promise<unknown>>();
  function withLock<T>(absolute: string, work: () => Promise<T>): Promise<T> {
    const previous = locks.get(absolute) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.catch(() => undefined);
    locks.set(absolute, settled);
    void settled.then(() => {
      if (locks.get(absolute) === settled) {
        locks.delete(absolute);
      }
    });
    return next;
  }

  const toRef = async (absolute: string): Promise<FileRef> => {
    const info = await stat(absolute);
    return { path: absolute, name: basename(absolute), size: info.size };
  };

  /** Reads up to `limit` bytes of a regular file (never a FIFO or device, which could hang). */
  async function readHead(absolute: string, limit: number) {
    const info = await stat(absolute);
    if (!info.isFile()) {
      throw new Error(`${basename(absolute)} isn't a regular file.`);
    }
    const handle = await open(absolute, "r");
    try {
      const length = Math.min(info.size, limit);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, 0);
      return { bytes: buffer, truncated: info.size > limit };
    } finally {
      await handle.close();
    }
  }

  async function readText(absolute: string) {
    const { bytes, truncated } = await readHead(absolute, TEXT_READ_BYTES);
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return null;
    }
    return { text: bytes.toString("utf8"), truncated };
  }

  return {
    root,
    resolvePath,
    contains,

    async ensure() {
      await mkdir(root, { recursive: true });
    },

    async list(dir = ""): Promise<WorkspaceEntry[]> {
      const absolute = await resolveReal(dir);
      const names = await readdir(absolute, { withFileTypes: true }).catch(
        () => []
      );
      // One broken link (or a file deleted mid-listing) shouldn't hide the rest.
      const settled = await Promise.allSettled(
        names
          .filter((entry) => !entry.name.startsWith("."))
          .map(async (entry) => {
            const full = join(absolute, entry.name);
            const info = await stat(full);
            return {
              path: full,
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
      const absolute = await resolveReal(path);
      const mediaType = IMAGE_TYPES[extname(absolute).toLowerCase()];
      if (mediaType) {
        const { bytes, truncated } = await readHead(absolute, IMAGE_READ_BYTES);
        return truncated
          ? ({ kind: "binary" } as const)
          : ({ kind: "image", mediaType, bytes } as const);
      }
      const text = await readText(absolute);
      return text
        ? ({ kind: "text", ...text } as const)
        : ({ kind: "binary" } as const);
    },

    async write(path: string, content: string) {
      const absolute = await resolveWritable(path);
      return withLock(absolute, async () => {
        await mkdir(dirname(absolute), { recursive: true });
        await writeFile(absolute, content);
        return toRef(absolute);
      });
    },

    /** Replaces one exact snippet, under the file's lock so a parallel edit can't be lost. */
    async edit(path: string, oldText: string, newText: string) {
      const absolute = await resolveWritable(path);
      return withLock(absolute, async () => {
        const current = await readText(absolute);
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
        await writeFile(
          absolute,
          current.text.replace(oldText, () => newText)
        );
        return { ok: true as const, file: await toRef(absolute) };
      });
    },

    ref: async (path: string) => toRef(await resolveReal(path)),

    /** Copies a file the user attached into `uploads/` so bots can open it. */
    async importFile(source: string) {
      if (!isAbsolute(source)) {
        throw new Error("Attachments must be absolute paths.");
      }
      const folder = await resolveWritable("uploads");
      await mkdir(folder, { recursive: true });
      const target = uniquePath(join(folder, basename(source)));
      await copyFile(source, target);
      return toRef(target);
    },
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;
