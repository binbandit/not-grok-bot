import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Apps opened from Finder get a bare PATH, so git, gh and MCP servers installed
 * with Homebrew or a version manager would be missing. Borrow the login shell's.
 */
export function useLoginShellPath() {
  if (process.platform === "win32" || !existsSync("/bin/zsh")) {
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
