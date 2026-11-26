import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// How main.js is imported: afresh on every load (Node caches modules by URL),
// with its own files following along, and with the line of a syntax error.

/** The query on a mod's module URLs that makes each load import it fresh. */
export const VERSION_PARAM = "ngb-v";

export const timeout = <T>(work: Promise<T>, ms: number, what: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} took longer than ${ms / 1000} seconds`)),
      ms
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/**
 * Node caches modules by URL, so main.js is imported with a version query
 * each load. This carries that query to the files it imports from its folder,
 * so they reload with it.
 *
 * It also keeps a mod's code to files in mods/ (`roots`: the folder's URL,
 * and where any mod folder that's a link really is). Bots can't change those
 * without the human's OK, but they can write elsewhere in the home folder, so
 * an approved main.js must not pull in `../../helper.js` or a package from a
 * node_modules above mods/ that no one approved.
 */
export function carryVersion(roots: () => string[]) {
  const inMods = (url: string) => roots().some((root) => url.startsWith(root));
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      const parent = context.parentURL;
      const fromMod = parent !== undefined && inMods(parent);
      if (
        (fromMod || inMods(specifier)) &&
        resolved.url.startsWith("file:") &&
        !inMods(resolved.url)
      ) {
        throw new Error(
          `Mods can only load files inside mods/ (packages go in the mod's own node_modules), not ${fileURLToPath(resolved.url)}`
        );
      }
      if (
        !(fromMod && inMods(resolved.url)) ||
        resolved.url.includes("/node_modules/")
      ) {
        return resolved;
      }
      const version = new URL(parent).searchParams.get(VERSION_PARAM);
      if (!version) {
        return resolved;
      }
      const url = new URL(resolved.url);
      url.searchParams.set(VERSION_PARAM, version);
      return { ...resolved, url: url.href };
    },
  });
}

const CHECK_TIMEOUT_MS = 5000;
const CHECKED_LOCATION = /^(?<path>.+):(?<line>\d+)$/mu;
const SYNTAX_ERROR = /^SyntaxError: .+$/mu;

/** Node's `--check` on one file: parses it without running any of it. Resolves to its stderr, or "" when it's fine. */
const check = (file: string) =>
  new Promise<string>((resolve) =>
    execFile(
      process.execPath,
      ["--check", file],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: CHECK_TIMEOUT_MS,
      },
      (error, _stdout, stderr) => resolve(error ? stderr : "")
    )
  );

/** One file's syntax error, as "main.js:4: SyntaxError: …" (`shown` names the file), or null. */
export async function syntaxErrorIn(
  file: string,
  shown: string
): Promise<string | null> {
  const output = await check(file);
  const message = SYNTAX_ERROR.exec(output)?.[0];
  if (!message) {
    return null;
  }
  const line = CHECKED_LOCATION.exec(output)?.groups?.line;
  return `${shown}${line ? `:${line}` : ""}: ${message}`;
}

/**
 * Module loaders (Node's and the window's) leave a syntax error's file and
 * line off the error, so ask Node itself (`--check`) which of the mod's
 * top-level files is broken and where, `first` first: "main.js:4".
 */
export async function syntaxErrorAt(
  dir: string,
  first: "main.js" | "ui.js"
): Promise<string | null> {
  const entries = await readdir(dir).catch(() => []);
  const files = [
    first,
    ...entries.filter((name) => name.endsWith(".js") && name !== first),
  ];
  for (const file of files) {
    // biome-ignore lint/performance/noAwaitInLoops: the first broken file is the answer.
    const output = await check(join(dir, file));
    const location = CHECKED_LOCATION.exec(output)?.groups;
    if (location) {
      return `${relative(realpathSync(dir), location.path ?? "") || file}:${location.line}`;
    }
  }
  return null;
}
