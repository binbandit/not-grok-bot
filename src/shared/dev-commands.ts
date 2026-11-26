import { plainWords, readsOnly } from "@/shared/approval-rules";

// "Allow routine dev commands": the middle ground between asking every time and
// running everything. It covers the repo's own test, build, lint and typecheck
// scripts, the toolchains' built-in ones, and git and gh commands that don't
// rewrite history, delete anything or reach past origin. Anything else asks.
// Like any test run, these execute code from the repo, including a task's own.

/** What the check needs to know about where a command runs. */
export type DevContext = {
  /** package.json scripts in the folder the command runs in. */
  scripts: Record<string, string>;
  /** The same scripts in the human's checkout, which a task bot can't edit. */
  trustedScripts: Record<string, string>;
  /** Whether the folder's Makefile and justfile match the human's checkout. */
  buildFilesTrusted: boolean;
  /** The task branch the command runs on, or null in the human's own checkout. */
  branch: string | null;
  /** The branch work merges into, which bots never push to. */
  baseBranch: string;
};

/** Script names that test, build, lint, typecheck or format, with variants like test:unit. */
const ROUTINE_SCRIPT =
  /^(?:test|tests|e2e|build|lint|typecheck|type-check|types|check|format|fmt)(?:[:-][\w:-]+)?$/u;

/** Arguments stay inside the folder: no absolute paths, home paths or climbing out. */
const PATH_PARTS = /[=/]/u;
const staysInside = (args: string[]) =>
  args.every(
    (arg) =>
      !(
        arg.startsWith("/") ||
        arg.startsWith("~") ||
        arg.split(PATH_PARTS).includes("..")
      )
  );

/**
 * A package.json script runs only when its name is routine and it reads the
 * same as in the human's checkout, so a bot can't swap in a command of its own.
 */
const trustedScript = (name: string | undefined, context: DevContext) =>
  name !== undefined &&
  ROUTINE_SCRIPT.test(name) &&
  context.scripts[name] !== undefined &&
  context.scripts[name] === context.trustedScripts[name];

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
  // bun's own test runner, whatever the scripts say.
  if (sub === "test") {
    return staysInside(rest);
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

/** make and just run their recipes, so the recipes must be the human's. */
const recipes = (targets: string[], context: DevContext) =>
  context.buildFilesTrusted &&
  targets.length > 0 &&
  targets.every((target) => ROUTINE_SCRIPT.test(target));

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
 * Pushing only to origin, only a task's branch (never the base), never forced
 * or deleting: the base branch only changes through a merge.
 */
const safePush = (args: string[], context: DevContext) => {
  const [remote = "origin", ...refspecs] = operands(args);
  return (
    context.branch !== null &&
    remote === "origin" &&
    flags(args).every((flag) => PUSH_FLAGS.has(flag)) &&
    refspecs.every(
      (refspec) =>
        !(refspec.startsWith("+") || refspec.startsWith(":")) &&
        refspec.split(":").at(-1) !== context.baseBranch
    )
  );
};

/** Fetching and pulling from origin, without pruning or rebasing. */
const fromOrigin = (banned: string[]) => (args: string[]) =>
  withoutFlags(...banned)(args) && (operands(args)[0] ?? "origin") === "origin";

/** Git subcommands that only add to a task branch; in the human's checkout only reads and fetches run. */
const GIT_WRITES: Record<string, (args: string[]) => boolean> = {
  add: withoutFlags("-p", "--patch", "-i", "--interactive", "-e", "--edit"),
  commit: withoutFlags("--amend", "-p", "--patch", "--interactive"),
  merge: () => true,
  pull: fromOrigin(["--rebase", "-r", "--force", "-f"]),
  "cherry-pick": () => true,
  revert: () => true,
  mv: withoutFlags("-f", "--force"),
  tag: withoutFlags("-d", "--delete", "-f", "--force"),
  switch: (args) => args[0] === "-c" || args[0] === "--create",
  checkout: (args) => args[0] === "-b" && args.length <= 3,
  stash: (args) =>
    ["push", "list", "show", "apply", undefined].includes(args[0]),
};
const GIT_READS: Record<string, (args: string[]) => boolean> = {
  fetch: fromOrigin(["--prune", "-p", "--prune-tags", "--refmap"]),
  "ls-files": () => true,
  blame: () => true,
  grep: withoutFlags("--no-index"),
  shortlog: () => true,
  describe: () => true,
  "merge-base": () => true,
  "rev-list": () => true,
  "show-ref": () => true,
  remote: (args) => args.every((arg) => arg === "-v" || arg === "--verbose"),
};

function gitCommand([sub = "", ...args]: string[], context: DevContext) {
  if (sub === "push") {
    return safePush(args, context);
  }
  if (GIT_READS[sub]) {
    return GIT_READS[sub](args);
  }
  return context.branch !== null && GIT_WRITES[sub]?.(args) === true;
}

/** gh subcommands that read, open pull requests and issues, or comment. Merging and closing stay the human's. */
const GH_SAFE: Record<string, readonly string[]> = {
  pr: ["checks", "comment", "create", "diff", "edit", "list", "status", "view"],
  issue: ["comment", "create", "list", "status", "view"],
  run: ["list", "view", "watch"],
  repo: ["view"],
  workflow: ["list", "view"],
  release: ["list", "view"],
  search: ["code", "commits", "issues", "prs", "repos"],
  auth: ["status"],
};
/** `gh api` reads only: these are how it would write. */
const GH_API_WRITES = [
  "-X",
  "-f",
  "-F",
  "--method",
  "--field",
  "--raw-field",
  "--input",
];
const writesWithApi = (arg: string) =>
  GH_API_WRITES.some((flag) =>
    flag.startsWith("--")
      ? arg === flag || arg.startsWith(`${flag}=`)
      : arg.startsWith(flag)
  );

function ghCommand([area = "", action = "", ...args]: string[]) {
  if (area === "api") {
    return ![action, ...args].some(writesWithApi);
  }
  return GH_SAFE[area]?.includes(action) === true && !args.includes("--web");
}

/** Whether a command is routine dev work a project's bots may run without asking. */
export function isRoutineDevCommand(
  command: string,
  context: DevContext
): boolean {
  if (readsOnly(command)) {
    return true;
  }
  const words = plainWords(command.trim());
  if (!words || words.length === 0) {
    return false;
  }
  const [program = "", ...rest] = words;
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
      return ghCommand(rest);
    default:
      if (TOOLCHAINS[program]) {
        return TOOLCHAINS[program].includes(rest[0] ?? "") && staysInside(rest);
      }
      return CHECKERS.has(program) && staysInside(rest);
  }
}
