import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

// "Install the ngb command" links the launcher that ships inside the app into
// a folder on the PATH, the way editors install their `code`-style commands.
// It only ever replaces a link that was its own.

/** A line every copy of the launcher has, so an old link can be told from someone else's `ngb`. */
const LAUNCHER_MARK = "Not Grok Bot's ngb command";
const NAME = "ngb";

export type LinkState =
  /** Links to this copy of the app. */
  | "installed"
  | "missing"
  /** Links to a copy of the app that moved or is gone. Installing replaces it. */
  | "stale"
  /** Some other program called ngb is there. */
  | "taken";

/** Where the link can go, best first: the user's own bin folders, then Homebrew's. */
export const binDirs = (home: string) => [
  join(home, ".local", "bin"),
  join(home, "bin"),
  join(home, ".bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

const writable = (dir: string) => {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The first folder that's on the PATH and that this user can write to. With
 * none, ~/.local/bin (made if need be), which the human then adds to the PATH.
 */
export function chooseBinDir(
  candidates: readonly string[],
  path: readonly string[],
  canWrite: (dir: string) => boolean = writable
) {
  const onPath = new Set(path.map((dir) => resolve(dir)));
  const found = candidates.find(
    (dir) => onPath.has(resolve(dir)) && canWrite(dir)
  );
  return found ?? candidates[0] ?? join(process.cwd(), NAME);
}

const isLauncher = (file: string) => {
  try {
    return readFileSync(file, "utf8").slice(0, 400).includes(LAUNCHER_MARK);
  } catch {
    return false;
  }
};

export function inspectLink(link: string, launcher: string): LinkState {
  let target: string;
  try {
    if (!lstatSync(link).isSymbolicLink()) {
      return "taken";
    }
    target = resolve(dirname(link), readlinkSync(link));
  } catch {
    return "missing";
  }
  if (
    existsSync(target) &&
    existsSync(launcher) &&
    realpathSync(target) === realpathSync(launcher)
  ) {
    return "installed";
  }
  // A launcher that's gone left a dangling link, named like ours.
  const gone = !existsSync(target) && basename(target) === NAME;
  return gone || isLauncher(target) ? "stale" : "taken";
}

/** Links `dir/ngb` to the launcher, replacing a link from an older copy of the app. */
export function installLink(dir: string, launcher: string) {
  if (!isLauncher(launcher)) {
    throw new Error(
      `The ngb command isn't built at ${launcher}. Run bun run build:cli.`
    );
  }
  const link = join(dir, NAME);
  const state = inspectLink(link, launcher);
  if (state === "taken") {
    throw new Error(
      `${link} is another program. Move it away, then install again.`
    );
  }
  mkdirSync(dir, { recursive: true });
  if (state !== "missing") {
    unlinkSync(link);
  }
  symlinkSync(launcher, link);
  return link;
}

/** Removes the link if it's this app's (current or stale). */
export function removeLink(link: string, launcher: string) {
  const state = inspectLink(link, launcher);
  if (state === "installed" || state === "stale") {
    unlinkSync(link);
  }
}
