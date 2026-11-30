import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { shellEnvironment } from "@/shell-env";

// Apps opened from Finder get a bare PATH, so git, gh, the plans' apps and MCP
// servers installed with Homebrew or a version manager would be missing. The
// app's PATH becomes the one the human's own shell sets up once it has been
// read (see shell-env.ts), which happens in the background from launch.

/**
 * Whether a program is on the PATH. Before the human's shell has been read
 * (the first seconds after launch) only the PATH the app was opened with counts.
 */
export const isInstalled = (name: string) => onPath(name) !== null;

/**
 * Where a program is on the PATH, such as the Claude Code or Codex app; null
 * when it isn't installed. Waits for the human's shell the first time, so a
 * turn or a status check right after launch doesn't miss what it installed.
 */
export async function findExecutable(name: string): Promise<string | null> {
  await shellEnvironment();
  return onPath(name);
}

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}
