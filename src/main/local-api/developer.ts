import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { app } from "electron";
import { describeError } from "@/errors";
import {
  binDirs,
  chooseBinDir,
  inspectLink,
  installLink,
  removeLink,
} from "@/local-api/command";
import type { Handlers, NgbCommand } from "@/shared/api";
import { shellEnvironment } from "@/shell-env";

// Settings → Developer: installing the `ngb` command, and the lines that set
// it up for Claude Code and Codex.

/** Paths a shell takes as one word without quotes. */
const SHELL_SAFE = /^[\w./~@%+=:,-]+$/u;
const SHELL_SPECIAL = /["\\$`]/gu;

/** The launcher that ships inside the app, or the built one in a checkout. */
const launcher = () =>
  app.isPackaged
    ? join(process.resourcesPath, "cli", "ngb")
    : join(app.getAppPath(), "out", "cli", "ngb");

/**
 * The PATH the human's terminal gets, from their own shell (see shell-env.ts),
 * read again in case they just changed their config.
 */
async function terminalPath() {
  const { PATH } = await shellEnvironment({ fresh: true });
  return (PATH ?? process.env.PATH ?? "").split(delimiter);
}

function shellWord(path: string, home: string) {
  const short = path.startsWith(`${home}/`)
    ? `~${path.slice(home.length)}`
    : path;
  return SHELL_SAFE.test(short)
    ? short
    : `"${path.replace(SHELL_SPECIAL, "\\$&")}"`;
}

/** What puts `dir` on the PATH for good, in the human's shell. */
function pathLine(dir: string, home: string) {
  const shell = basename(process.env.SHELL ?? "zsh");
  const inHome = dir.startsWith(`${home}/`)
    ? `$HOME${dir.slice(home.length)}`
    : dir;
  if (shell === "fish") {
    return `fish_add_path ${shellWord(dir, home)}`;
  }
  const rc = shell === "bash" ? "~/.bash_profile" : "~/.zshrc";
  return `echo 'export PATH="${inHome}:$PATH"' >> ${rc}`;
}

type DeveloperHandlers = Pick<
  Handlers,
  "ngbCommand" | "installNgbCommand" | "removeNgbCommand"
>;

export function createDeveloperControls(): DeveloperHandlers {
  const home = homedir();
  // NGB_BIN_DIR picks the folder outright (the e2e tests keep their link out of ~).
  const candidates = process.env.NGB_BIN_DIR
    ? [process.env.NGB_BIN_DIR]
    : binDirs(home);

  // Asked again each time the tab opens, in case the human changed their shell's config.
  let terminal: Promise<string[]> | null = null;

  async function status(): Promise<NgbCommand> {
    terminal ??= terminalPath();
    const path = await terminal;
    const own = launcher();
    // Already linked somewhere (maybe before the PATH changed)? Report that one.
    const existing = candidates
      .map((dir) => join(dir, "ngb"))
      .find((candidate) => inspectLink(candidate, own) === "installed");
    const link = existing ?? join(chooseBinDir(candidates, path), "ngb");
    const state = inspectLink(link, own);
    const onPath = path.includes(dirname(link));
    const installed = state === "installed";
    return {
      link,
      state,
      onPath,
      absolute: installed ? link : own,
      pathLine: onPath ? null : pathLine(dirname(link), home),
    };
  }

  return {
    ngbCommand: () => {
      terminal = terminalPath();
      return status();
    },

    installNgbCommand: async () => {
      try {
        const { link } = await status();
        installLink(dirname(link), launcher());
        return await status();
      } catch (error) {
        return { error: describeError(error) };
      }
    },

    removeNgbCommand: async () => {
      removeLink((await status()).link, launcher());
      return status();
    },
  };
}
