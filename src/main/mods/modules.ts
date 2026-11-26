import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join, relative } from "node:path";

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
 */
export function carryVersion(modsUrl: string) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      const parent = context.parentURL;
      if (
        !(parent?.startsWith(modsUrl) && resolved.url.startsWith(modsUrl)) ||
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
    const output = await new Promise<string>((resolve) =>
      execFile(
        process.execPath,
        ["--check", join(dir, file)],
        {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          timeout: CHECK_TIMEOUT_MS,
        },
        (error, _stdout, stderr) => resolve(error ? stderr : "")
      )
    );
    const location = CHECKED_LOCATION.exec(output)?.groups;
    if (location) {
      return `${relative(realpathSync(dir), location.path ?? "") || file}:${location.line}`;
    }
  }
  return null;
}
