import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

// "Allow routine dev commands" runs a repo's own checks without asking, so what
// those checks mean has to stay the human's. This compares a folder's build
// setup with the trusted base it came from, whole files and whole script sets:
// everything a package manager, make, just, cargo, deno, a version manager or
// git's hooks read to decide what to run. A task that changed any of it (one
// pretest hook, an extra GNUmakefile, a new .npmrc) makes routine commands ask.
//
// What this protects is the recipe, not the code under test. A check still
// loads the task's sources and tests, tool configs written as code
// (eslint.config.js, vite.config.ts, conftest.py, build.rs), helper scripts its
// recipes call and installed dependencies, and runs them as the user. That's
// inherent in a coding agent running its own tests; the chief reviews that
// code before anything merges.

const run = promisify(execFile);

/** Whether a folder's build setup reads as on its trusted base. */
export type SetupTrust = {
  /** Scripts, build files, runner settings and toolchain pins are unchanged. */
  setup: boolean;
  /** The hooks git would run are the human's: there are none, or the setup is unchanged. */
  hooks: boolean;
};

const UNTRUSTED: SetupTrust = { setup: false, hooks: false };

/**
 * Setup files at the top of the folder, where commands run. Ignored copies
 * count too: a bot can write a .npmrc that git never shows.
 */
const TOP_LEVEL = [
  // Package managers: their settings (script-shell, node-options, yarnPath, preload), binaries and plugins.
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".yarn/releases",
  ".yarn/plugins",
  ".pnpmfile.cjs",
  "pnpm-workspace.yaml",
  "bunfig.toml",
  // Cargo's runners, wrappers and aliases; which Rust and Deno run, and how.
  ".cargo/config",
  ".cargo/config.toml",
  "rust-toolchain",
  "rust-toolchain.toml",
  "deno.json",
  "deno.jsonc",
  // Version managers pick which node or python a command finds, even a local build (path:).
  ".tool-versions",
  "mise.toml",
  ".mise.toml",
  "mise/config.toml",
  ".mise/config.toml",
  ".config/mise.toml",
  ".config/mise",
  ".nvmrc",
  ".node-version",
  ".python-version",
  ".ruby-version",
  // Hook managers that run commands from the tree.
  ".pre-commit-config.yaml",
  "lefthook.yml",
  ".lefthook.yml",
  "lefthook-local.yml",
  ".lefthook-local.yml",
  ".lefthook",
  ".lintstagedrc",
  ".simple-git-hooks.json",
  ".simple-git-hooks.js",
  ".simple-git-hooks.cjs",
].map((path) => `:(icase)${path}`);
const TOP_LEVEL_PATTERNS = [
  "mise.*.toml",
  ".mise.*.toml",
  ".lintstagedrc.*",
  "lint-staged.config.*",
].map((pattern) => `:(glob,icase)${pattern}`);

/**
 * Build files anywhere in the tree, since recipes run nested ones (make -C,
 * just modules), and git hooks kept in it. Ignored ones are what an install
 * generated (dependencies' Makefiles, husky's .husky/_ stubs), which count as
 * installed code rather than the recipe.
 */
const ANYWHERE = [
  "**/makefile",
  "**/gnumakefile",
  "**/*.mk",
  "**/justfile",
  "**/.justfile",
  "**/*.just",
  ".husky/**",
].map((pattern) => `:(glob,icase)${pattern}`);
const PACKAGE_JSON = ":(glob)**/package.json";

/**
 * The parts of package.json that decide what runs: the whole script set (so
 * pre and post hooks too), the package manager, config values scripts read and
 * hook managers' settings. Dependencies and the rest can change freely.
 */
const RUN_FIELDS = [
  "scripts",
  "packageManager",
  "devEngines",
  "config",
  "volta",
  "lint-staged",
  "husky",
  "simple-git-hooks",
  "pre-commit",
] as const;

/** package.json reduced to what decides what runs, or its raw text when it isn't JSON. */
export function runSection(text: string | null): string {
  if (text === null) {
    return "{}";
  }
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    return JSON.stringify(RUN_FIELDS.map((field) => json[field] ?? null));
  } catch {
    return text;
  }
}

const MAKE_INCLUDE = /^[ \t]*[-s]?include[ \t]+(?<files>.+)$/gmu;
const WILDCARD = /^\$\(wildcard (?<patterns>[^$()]+)\)$/u;
const GLOB = /[*?[]/u;
const WORDS = /\s+/u;
const COMMENT = /#.*$/u;

/**
 * The files a makefile includes, as pathspecs: literal names, and the patterns
 * of $(wildcard …). Null when an include is computed some other way, so the
 * setup can't be pinned down and nothing make runs is trusted.
 */
export function makeIncludes(text: string): string[] | null {
  const specs: string[] = [];
  for (const match of text.matchAll(MAKE_INCLUDE)) {
    const files = (match.groups?.files ?? "").replace(COMMENT, "").trim();
    const wildcard = WILDCARD.exec(files)?.groups?.patterns;
    if (wildcard) {
      specs.push(
        ...wildcard
          .trim()
          .split(WORDS)
          .map((pattern) => `:(glob)${pattern}`)
      );
    } else if (files.includes("$")) {
      return null;
    } else {
      specs.push(
        ...files
          .split(WORDS)
          .filter(Boolean)
          .map((file) => (GLOB.test(file) ? `:(glob)${file}` : file))
      );
    }
  }
  return specs;
}

const JUST_IMPORT =
  /^[ \t]*(?:import\??|mod\??[ \t]+\w+)[ \t]+(?<quote>['"])(?<path>[^'"]+)\k<quote>/gmu;
const JUST_DOTENV =
  /^[ \t]*set[ \t]+dotenv-(?:filename|path)[ \t]*:=[ \t]*(?<quote>['"])(?<path>[^'"]+)\k<quote>/gmu;

/** The files a justfile imports or loads variables from (with dotenv-load, .env). */
export function justIncludes(text: string): string[] {
  const paths = [...text.matchAll(JUST_IMPORT), ...text.matchAll(JUST_DOTENV)]
    .map((match) => match.groups?.path ?? "")
    .filter(Boolean);
  return text.includes("dotenv") ? [...paths, ".env"] : paths;
}

/** git for reading the setup, kept from running hooks or rewriting the index while it looks. */
async function git(cwd: string, args: string[]) {
  const { stdout } = await run(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      ...args,
    ],
    { cwd, timeout: 20_000, maxBuffer: 10 * 1024 * 1024 }
  );
  return stdout;
}
const paths = (output: string) => output.split("\0").filter(Boolean);

const readText = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/**
 * The commit a folder's setup is judged against. A task's worktree is trusted
 * as far as it shares history with the base branch, so merging the base in
 * keeps it trusted and its own commits don't. Full ref names keep a branch or
 * tag a bot made (origin/main, say) from standing in for the real base. The
 * human's own checkout is trusted as committed, since bots don't commit there
 * without asking.
 */
async function trustedCommit(folder: string, base: string | null) {
  if (base === null) {
    return (await git(folder, ["rev-parse", "--verify", "HEAD"])).trim();
  }
  // origin's copy when there is one, since that's where work merges.
  const refs = [`refs/remotes/origin/${base}`, `refs/heads/${base}`];
  const exists = await Promise.all(
    refs.map((ref) =>
      git(folder, ["rev-parse", "--verify", "--quiet", ref]).then(
        () => true,
        () => false
      )
    )
  );
  const found = refs.find((_, i) => exists[i]);
  if (!found) {
    throw new Error(`No ${base} branch to compare with.`);
  }
  return (await git(folder, ["merge-base", "HEAD", found])).trim();
}

/** The pathspecs of files the top-level makefiles and justfile include, following includes of includes. */
function includedFiles(folder: string): string[] | null {
  const found = new Set<string>();
  const pending = ["GNUmakefile", "makefile", "Makefile"];
  while (pending.length > 0 && found.size < 50) {
    const file = pending.pop() ?? "";
    const text = readText(join(folder, file));
    if (text === null) {
      continue;
    }
    const included = makeIncludes(text);
    if (included === null) {
      return null;
    }
    for (const spec of included) {
      if (!found.has(spec)) {
        found.add(spec);
        if (!spec.startsWith(":(")) {
          pending.push(spec);
        }
      }
    }
  }
  for (const file of ["justfile", "Justfile", ".justfile"]) {
    const text = readText(join(folder, file));
    for (const path of text === null ? [] : justIncludes(text)) {
      found.add(path);
    }
  }
  // An include that climbs out of the folder can't be compared with the base.
  if ([...found].some((spec) => spec.startsWith("/") || spec.includes(".."))) {
    return null;
  }
  return [...found];
}

/** Where git looks for hooks (core.hooksPath or .git/hooks), and whether any are there. */
async function hooksOf(folder: string) {
  const output = await run("git", ["rev-parse", "--git-path", "hooks"], {
    cwd: folder,
  }).then(({ stdout }) => stdout.trim());
  const dir = isAbsolute(output) ? output : join(folder, output);
  let active = false;
  try {
    active = readdirSync(dir).some((name) => !name.endsWith(".sample"));
  } catch {
    // No hooks folder, so no hooks.
  }
  // Hooks kept in the tree (core.hooksPath=.husky/_) are part of the setup; bots can't write .git's own.
  const [first, ...rest] = relative(folder, dir).split(sep);
  const inTree =
    first !== undefined &&
    first !== "" &&
    first !== ".." &&
    first !== ".git" &&
    !isAbsolute(first);
  return {
    active,
    spec: inTree ? `:(icase)${[first, ...rest].join("/")}` : null,
  };
}

/** Whether a folder's package.json files decide to run anything differently than at the trusted commit. */
async function scriptsChanged(folder: string, commit: string, files: string[]) {
  const before = await Promise.all(
    files.map((file) =>
      git(folder, ["show", `${commit}:${file}`]).catch(() => null)
    )
  );
  return files.some(
    (file, i) =>
      runSection(before[i] ?? null) !== runSection(readText(join(folder, file)))
  );
}

/**
 * Whether the build setup in `folder` reads as on its trusted base: the fork
 * point with `base` for a task's worktree, or HEAD for the human's checkout
 * (`base` null). Anything git can't answer counts as changed.
 */
export async function setupTrust(
  folder: string,
  base: string | null
): Promise<SetupTrust> {
  try {
    const includes = includedFiles(folder);
    if (includes === null) {
      return UNTRUSTED;
    }
    const [commit, hooks] = await Promise.all([
      trustedCommit(folder, base),
      hooksOf(folder),
    ]);
    const topLevel = [...TOP_LEVEL, ...TOP_LEVEL_PATTERNS, ...includes];
    const anywhere = [...ANYWHERE, ...(hooks.spec ? [hooks.spec] : [])];
    const [changed, added, addedAnywhere] = await Promise.all([
      git(folder, [
        "diff",
        "--name-only",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "-z",
        commit,
        "--",
        ...topLevel,
        ...anywhere,
        PACKAGE_JSON,
      ]),
      git(folder, ["ls-files", "--others", "-z", "--", ...topLevel]),
      git(folder, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        ...anywhere,
        PACKAGE_JSON,
      ]),
    ]);
    const touched = new Set(paths(changed + added + addedAnywhere));
    const manifests = [...touched].filter(
      (path) => basename(path) === "package.json"
    );
    const unchanged =
      touched.size === manifests.length &&
      !(await scriptsChanged(folder, commit, manifests));
    return { setup: unchanged, hooks: unchanged || !hooks.active };
  } catch {
    return UNTRUSTED;
  }
}
