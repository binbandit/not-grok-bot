import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
  sep,
} from "node:path";
import type { FileRef, WorkspaceEntry } from "@/shared/types";

// A folder a bot works in: the shared computer, a project's repo, or a task's
// worktree. Paths (relative, or absolute inside the root) are always resolved
// inside it, so a bad path can't touch the rest of the Mac.

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

export function createWorkspace(root: string) {
  const contains = (absolute: string) =>
    absolute === root || absolute.startsWith(root + sep);
  const resolvePath = (path: string) => {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
    if (!contains(absolute)) {
      throw new Error(`"${path}" is outside the workspace.`);
    }
    return absolute;
  };

  const toRef = async (absolute: string): Promise<FileRef> => {
    const info = await stat(absolute);
    return { path: absolute, name: basename(absolute), size: info.size };
  };

  return {
    root,
    resolvePath,
    contains,

    async ensure() {
      await mkdir(root, { recursive: true });
    },

    async list(dir = ""): Promise<WorkspaceEntry[]> {
      const absolute = resolvePath(dir);
      const names = await readdir(absolute, { withFileTypes: true }).catch(
        () => []
      );
      const entries = await Promise.all(
        names
          .filter((entry) => !entry.name.startsWith("."))
          .map(async (entry) => {
            const full = join(absolute, entry.name);
            const info = await stat(full);
            return {
              path: full,
              name: entry.name,
              dir: entry.isDirectory(),
              size: info.size,
              modifiedAt: info.mtimeMs,
            };
          })
      );
      return entries.sort(
        (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)
      );
    },

    async read(path: string) {
      const absolute = resolvePath(path);
      const mediaType = IMAGE_TYPES[extname(absolute).toLowerCase()];
      const bytes = await readFile(absolute);
      if (mediaType) {
        return { kind: "image" as const, mediaType, bytes };
      }
      if (bytes.subarray(0, 8000).includes(0)) {
        return { kind: "binary" as const };
      }
      return { kind: "text" as const, text: bytes.toString("utf8") };
    },

    async write(path: string, content: string) {
      const absolute = resolvePath(path);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, content);
      return toRef(absolute);
    },

    ref: (path: string) => toRef(resolvePath(path)),

    /** Copies a file the user attached into `uploads/` so bots can open it. */
    async importFile(source: string) {
      if (!isAbsolute(source)) {
        throw new Error("Attachments must be absolute paths.");
      }
      const target = resolvePath(join("uploads", basename(source)));
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
      return toRef(target);
    },
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;
