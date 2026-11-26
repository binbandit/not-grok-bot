import type { Place } from "@/shared/approval-rules";
import { plainWords, readsOnly, viewsGitHub } from "@/shared/approval-rules";

// "Allow routine dev commands": the middle ground between asking every time and
// running everything. It covers the repo's own test, build, lint and typecheck
// scripts, the toolchains' built-in ones, questions about the toolchain
// (node --version, mise ls), and git and gh in shapes checked here: nothing that
// rewrites history, deletes, reaches the base branch or past origin, or reads a
// file outside the folder to publish it. Anything else asks.
//
// What it protects is the recipe, not the code under test. Scripts run only
// while the build setup (every script and hook, the build files, the runners'
// settings, the toolchain pins) reads as on the trusted base, so a task can't
// change what `npm test` means. Running the tests still runs the task's own
// sources and tests as the user: that's inherent in a coding agent checking
// its work, and the chief reviews that code before it merges.

/** What the check needs to know about where a command runs. */
export type DevContext = {
  /** package.json scripts in the folder the command runs in. */
  scripts: Record<string, string>;
  /** Whether the folder's build setup reads as on the trusted base (see build-setup.ts). */
  setupTrusted: boolean;
  /** Whether the git hooks a commit, merge, fetch or push would run are the human's. */
  hooksTrusted: boolean;
  /** The task branch the command runs on, or null in the human's own checkout. */
  branch: string | null;
  /** The branch work merges into, which bots never push to. */
  baseBranch: string;
  /** Where it runs, for reads that name paths. */
  place?: Place;
};

/** Script names that test, build, lint, typecheck or format, with variants like test:unit. */
const ROUTINE_SCRIPT =
  /^(?:test|tests|e2e|build|lint|typecheck|type-check|types|check|format|fmt)(?:[:-][\w:-]+)?$/u;

/** Where an argument would lead if it were a path, including the value of --flag=value. */
const PATH_PARTS = /[=/]/u;
/**
 * Arguments stay inside the folder: no absolute paths, home paths or climbing
 * out, whether bare or as --flag=/path. A short flag with something attached
 * (-F/etc/x) can't be told from a path, so it counts as one.
 */
const staysInside = (args: string[]) =>
  args.every((arg) => {
    const value = arg.startsWith("--") ? arg.slice(arg.indexOf("=") + 1) : arg;
    return !(
      value.startsWith("/") ||
      value.startsWith("~") ||
      arg.split(PATH_PARTS).includes("..") ||
      (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("/"))
    );
  });

/** A package.json script runs only when its name is routine and the setup it runs in is the human's. */
const trustedScript = (name: string | undefined, context: DevContext) =>
  name !== undefined &&
  ROUTINE_SCRIPT.test(name) &&
  context.scripts[name] !== undefined &&
  context.setupTrusted;

/** npm reads flags after the script as its own config, so extra arguments must follow `--`. */
function npmScript([sub, ...rest]: string[], context: DevContext) {
  const [name, args] =
    sub === "run" || sub === "run-script"
      ? [rest[0], rest.slice(1)]
      : sub === "test" || sub === "t"
        ? ["test", rest]
        : [undefined, []];
  return (
    trustedScript(name, context) && (args.length === 0 || args[0] === "--")
  );
}

/** pnpm and yarn run a script by name, with or without `run`, passing on what follows. */
function packageScript([sub, ...rest]: string[], context: DevContext) {
  const [name, args] = sub === "run" ? [rest[0], rest.slice(1)] : [sub, rest];
  return trustedScript(name, context) && staysInside(args);
}

function bunCommand([sub, ...rest]: string[], context: DevContext) {
  // bun's own test runner, whatever the scripts say (bunfig.toml is part of the setup).
  if (sub === "test") {
    return context.setupTrusted && staysInside(rest);
  }
  return sub === "run" && trustedScript(rest[0], context)
    ? staysInside(rest.slice(1))
    : false;
}

/** Toolchain subcommands that build, check, lint, format or test. */
const TOOLCHAINS: Record<string, readonly string[]> = {
  cargo: ["build", "check", "clippy", "fmt", "test"],
  go: ["build", "fmt", "test", "vet"],
  swift: ["build", "test"],
  deno: ["check", "fmt", "lint", "test"],
  ruff: ["check", "format"],
  biome: ["check", "ci", "format", "lint"],
};
/** Programs that only ever check or format. */
const CHECKERS = new Set(["eslint", "mypy", "prettier", "pytest", "tsc"]);
/** Flags that hand a toolchain another program to run its tests or compiler through. */
const RUNS_THROUGH = /^-(?:-?exec|-?toolexec|-?vettool|-config)(?:=|$)/u;

/** make and just run their recipes, so the recipes must be the human's. */
const recipes = (targets: string[], context: DevContext) =>
  context.setupTrusted &&
  targets.length > 0 &&
  targets.every((target) => ROUTINE_SCRIPT.test(target));

/**
 * How to ask each toolchain its version. A version manager's shim picks the
 * binary from the folder's pins, so these need the setup to be the human's too.
 */
const VERSION_QUERIES: Record<string, readonly string[]> = {
  node: ["--version", "-v"],
  npm: ["--version", "-v"],
  pnpm: ["--version", "-v"],
  yarn: ["--version", "-v"],
  bun: ["--version", "-v", "--revision"],
  deno: ["--version", "-V"],
  tsc: ["--version", "-v"],
  python: ["--version", "-V"],
  python3: ["--version", "-V"],
  pip: ["--version", "-V"],
  pip3: ["--version", "-V"],
  uv: ["--version", "-V", "version"],
  ruby: ["--version", "-v"],
  cargo: ["--version", "-V"],
  rustc: ["--version", "-V"],
  rustup: ["--version", "-V"],
  go: ["version"],
  swift: ["--version"],
  java: ["--version", "-version"],
  make: ["--version", "-v"],
  just: ["--version", "-V"],
  git: ["--version", "version"],
  gh: ["--version", "version"],
  mise: ["--version", "-v", "version"],
  fnm: ["--version", "-V"],
  brew: ["--version"],
};
/** Version managers' listings of what's installed and in use. */
const TOOLCHAIN_LISTINGS: Record<string, readonly string[]> = {
  mise: ["ls", "list", "current", "where", "which"],
  fnm: ["list", "ls", "current"],
  asdf: ["list", "current", "where", "which"],
  pyenv: ["versions", "version", "which"],
  rbenv: ["versions", "version", "which"],
  nodenv: ["versions", "version", "which"],
  volta: ["list", "which"],
  brew: ["--prefix", "list", "ls", "info"],
};
const asksToolchain = (
  program: string,
  [first = "", ...rest]: string[],
  context: DevContext
) =>
  context.setupTrusted &&
  ((rest.length === 0 && VERSION_QUERIES[program]?.includes(first) === true) ||
    (TOOLCHAIN_LISTINGS[program]?.includes(first) === true &&
      staysInside(rest)));

const PUSH_FLAGS = new Set(["-u", "--set-upstream"]);
const SHORT_FLAGS = /^-[a-zA-Z]{2,}$/u;
const flags = (args: string[]) => args.filter((arg) => arg.startsWith("-"));
const operands = (args: string[]) => args.filter((arg) => !arg.startsWith("-"));

/**
 * True unless an argument is one of the banned flags. git takes long flags
 * abbreviated (--amen) and short ones bundled (-fd), so those count too.
 */
const withoutFlags =
  (...banned: string[]) =>
  (args: string[]) =>
    !args.some((arg) => {
      const name = arg.split("=")[0] ?? arg;
      const bundled = SHORT_FLAGS.test(name)
        ? [...name.slice(1)].map((letter) => `-${letter}`)
        : [name];
      return banned.some((flag) =>
        flag.startsWith("--")
          ? name.length > 2 && flag.startsWith(name)
          : bundled.includes(flag)
      );
    });

/**
 * The one push that runs without asking: the task's own branch to the same
 * branch on origin, spelled out (`git push -u origin ngb/fix`, or
 * `HEAD:ngb/fix`, or with refs/heads/). Without a refspec git's config picks
 * the destination, so a bare `git push` asks, as does anything forced,
 * deleting, tagging or aimed elsewhere: the base branch only changes through a
 * merge.
 */
function taskPush(args: string[], context: DevContext) {
  const { branch } = context;
  if (branch === null || branch === context.baseBranch) {
    return false;
  }
  const [remote, refspec = "", ...more] = operands(args);
  const [source = "", destination = source, ...rest] = refspec.split(":");
  const own = [branch, `refs/heads/${branch}`];
  return (
    remote === "origin" &&
    more.length === 0 &&
    rest.length === 0 &&
    flags(args).every((flag) => PUSH_FLAGS.has(flag)) &&
    [...own, "HEAD"].includes(source) &&
    own.includes(destination)
  );
}

/**
 * Fetching and pulling from origin into the usual places. A refspec with a
 * destination (origin/x:main) would move a local branch, so those ask, as do
 * flags beyond these (--upload-pack runs a program).
 */
const fromOrigin =
  (allowed: readonly string[]) =>
  (args: string[]): boolean => {
    const [remote = "origin", ...refspecs] = operands(args);
    return (
      remote === "origin" &&
      refspecs.every(
        (refspec) => !(refspec.includes(":") || refspec.startsWith("+"))
      ) &&
      flags(args).every((flag) => allowed.includes(flag))
    );
  };
const QUIET = ["-q", "--quiet", "-v", "--verbose", "--no-tags"];

/**
 * Git subcommands that only add to a task branch; in the human's checkout only
 * reads and fetches run. None reads a file from outside the folder (commit -F
 * /path could put a secret in a commit), and tags, which could pass for a
 * branch, ask.
 */
const GIT_WRITES: Record<string, (args: string[]) => boolean> = {
  add: withoutFlags("-p", "--patch", "-i", "--interactive", "-e", "--edit"),
  commit: withoutFlags("--amend", "-p", "--patch", "--interactive"),
  merge: () => true,
  pull: fromOrigin([...QUIET, "--no-edit", "--no-rebase", "--ff", "--ff-only"]),
  "cherry-pick": () => true,
  revert: () => true,
  mv: withoutFlags("-f", "--force"),
  switch: (args) => args[0] === "-c" || args[0] === "--create",
  checkout: (args) => args[0] === "-b" && args.length <= 3,
  stash: (args) =>
    ["push", "list", "show", "apply", undefined].includes(args[0]),
};
/** Git commands that can run hooks (commit, merge, checkout, push, and fetch's reference-transaction). */
const RUNS_HOOKS = new Set([
  "commit",
  "merge",
  "pull",
  "cherry-pick",
  "revert",
  "switch",
  "checkout",
  "push",
  "fetch",
]);

function gitCommand([sub = "", ...args]: string[], context: DevContext) {
  if (RUNS_HOOKS.has(sub) && !context.hooksTrusted) {
    return false;
  }
  if (sub === "push") {
    return taskPush(args, context);
  }
  if (sub === "fetch") {
    return fromOrigin(QUIET)(args);
  }
  return (
    context.branch !== null &&
    staysInside(args) &&
    GIT_WRITES[sub]?.(args) === true
  );
}

/** A gh option: its one-letter form, and whether it takes a value. */
type GhOption = { short?: string; value?: true };
type GhShape = {
  options: Record<string, GhOption>;
  /** Which operands (a pull request or issue number) it may name. */
  operands: (operands: string[], context: DevContext) => boolean;
  /** Only on a task's own branch, where the pull request is its own. */
  taskOnly?: true;
};

/**
 * The operands of a gh command whose options are all ones the shape knows, or
 * null. Long options take their value after = or as the next argument; a
 * value attached to a one-letter flag (-bText) or a cluster (-dw) counts as
 * unknown, so nothing slips through as one. `values` collects what was given.
 */
function ghOperands(
  args: string[],
  known: Record<string, GhOption>,
  values: Map<string, string>
): string[] | null {
  const byShort = new Map<string, string>(
    Object.entries(known).flatMap(([name, option]) =>
      option.short ? [[`-${option.short}`, name]] : []
    )
  );
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const long = arg.startsWith("--");
    const name = long
      ? arg.slice(2, equals === -1 ? undefined : equals)
      : byShort.get(arg);
    const option = name === undefined ? undefined : known[name];
    if (!(name && option)) {
      return null;
    }
    if (long && equals !== -1) {
      if (!option.value) {
        return null;
      }
      values.set(name, arg.slice(equals + 1));
    } else if (option.value) {
      i += 1;
      const value = args[i];
      if (value === undefined) {
        return null;
      }
      values.set(name, value);
    }
  }
  return positional;
}

/** Text a write publishes is given inline; --body-file, --template and --editor would read or run something local. */
const BODY: GhOption = { short: "b", value: true };
const TEXT: Record<string, GhOption> = {
  title: { short: "t", value: true },
  body: BODY,
};
const LABELS: Record<string, GhOption> = {
  label: { short: "l", value: true },
  assignee: { short: "a", value: true },
  milestone: { short: "m", value: true },
};
const NUMBER = /^\d+$/u;
/** One pull request or issue in this repo, by number (not a URL, which could be any repo's). */
const oneNumber = ([number, ...rest]: string[]) =>
  number !== undefined && NUMBER.test(number) && rest.length === 0;
const none = (positional: string[]) => positional.length === 0;

/** gh writes that run without asking, each with the arguments it may take. Merging, closing, reviews and other repos stay the human's. */
const GH_WRITES: Record<string, Record<string, GhShape>> = {
  pr: {
    create: {
      options: {
        ...TEXT,
        ...LABELS,
        base: { short: "B", value: true },
        head: { short: "H", value: true },
        reviewer: { short: "r", value: true },
        draft: { short: "d" },
        fill: { short: "f" },
        "fill-first": {},
        "fill-verbose": {},
        "no-maintainer-edit": {},
      },
      operands: none,
      taskOnly: true,
    },
    comment: {
      options: { body: BODY },
      operands: (positional, context) =>
        oneNumber(positional) ||
        (positional.length === 1 && positional[0] === context.branch) ||
        (none(positional) && context.branch !== null),
    },
    edit: {
      options: {
        ...TEXT,
        "add-label": { value: true },
        "remove-label": { value: true },
        "add-reviewer": { value: true },
        "add-assignee": { value: true },
        milestone: { short: "m", value: true },
      },
      operands: none,
      taskOnly: true,
    },
  },
  issue: {
    create: { options: { ...TEXT, ...LABELS }, operands: none },
    comment: {
      options: { body: BODY },
      operands: oneNumber,
    },
  },
};
/** gh commands that only read. Any flag goes, except opening the human's browser. */
const GH_READS: Record<string, readonly string[]> = {
  pr: ["checks", "diff", "list", "status", "view"],
  issue: ["list", "status", "view"],
  run: ["list", "view", "watch"],
  repo: ["view"],
  workflow: ["list", "view"],
  release: ["list", "view"],
  search: ["code", "commits", "issues", "prs", "repos"],
  label: ["list"],
};

/** `gh api` reads only: these are how it would write, alone or in a cluster (-iX, -fq). */
const GH_API_WRITES =
  /^(?:--(?:method|field|raw-field|input)(?:=|$)|-[a-zA-Z]*[XfF])/u;

/** gh in shapes checked here. auth never runs this way: auth status can print the token. */
function ghCommand(
  [area = "", action = "", ...args]: string[],
  context: DevContext
) {
  if (area === "api") {
    return ![action, ...args].some((arg) => GH_API_WRITES.test(arg));
  }
  if (GH_READS[area]?.includes(action)) {
    return viewsGitHub(args);
  }
  const shape = GH_WRITES[area]?.[action];
  if (!shape || (shape.taskOnly && context.branch === null)) {
    return false;
  }
  const values = new Map<string, string>();
  const positional = ghOperands(args, shape.options, values);
  const base = values.get("base");
  const head = values.get("head");
  return (
    positional !== null &&
    (base === undefined || base === context.baseBranch) &&
    (head === undefined || head === context.branch) &&
    shape.operands(positional, context)
  );
}

/** Whether a command is routine dev work a project's bots may run without asking. */
export function isRoutineDevCommand(
  command: string,
  context: DevContext
): boolean {
  if (readsOnly(command, context.place)) {
    return true;
  }
  const words = plainWords(command.trim());
  if (!words || words.length === 0) {
    return false;
  }
  const [program = "", ...rest] = words;
  if (asksToolchain(program, rest, context)) {
    return true;
  }
  switch (program) {
    case "npm":
      return npmScript(rest, context);
    case "pnpm":
    case "yarn":
      return packageScript(rest, context);
    case "bun":
      return bunCommand(rest, context);
    case "make":
    case "just":
      return recipes(rest, context);
    case "git":
      return gitCommand(rest, context);
    case "gh":
      return ghCommand(rest, context);
    default:
      if (!context.setupTrusted || rest.some((arg) => RUNS_THROUGH.test(arg))) {
        return false;
      }
      if (TOOLCHAINS[program]) {
        return TOOLCHAINS[program].includes(rest[0] ?? "") && staysInside(rest);
      }
      return CHECKERS.has(program) && staysInside(rest);
  }
}
