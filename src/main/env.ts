import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Apps opened from Finder get a bare PATH, so git, gh and MCP servers installed
 * with Homebrew or a version manager would be missing. Borrow the login shell's.
 * With NGB_KEEP_PATH set, the PATH the app was launched with is kept as is: the
 * e2e tests put a fake `codex` first, and the login shell would reorder it.
 */
export function useLoginShellPath() {
  if (
    process.platform === "win32" ||
    process.env.NGB_KEEP_PATH ||
    !existsSync("/bin/zsh")
  ) {
    return;
  }
  try {
    const path = execFileSync("/bin/zsh", ["-lc", 'printf %s "$PATH"'], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (path) {
      process.env.PATH = path;
    }
  } catch {
    // Keep the PATH we were given.
  }
}

/** Whether a program is on the PATH. */
export const isInstalled = (name: string) => findExecutable(name) !== null;

/** Where a program is on the PATH, such as the Claude Code or Codex app; null when it isn't installed. */
export function findExecutable(name: string): string | null {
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
