// "Always allow" saves a rule for run_command, such as `npm test`, `git commit` or
// `ls`. A rule only ever covers plain commands: words of ordinary characters,
// plus quoted text with nothing the shell would expand. Anything zsh could turn
// into code or another path (globs and their qualifiers, $…, (…), a leading ~
// or =, ;, |, &, redirects, backticks) always asks again. Commands that only
// look never ask at all: read-only git and gh, which, and reading or listing
// the bot's own workspace (the way read_file and list_files already can).

/** Characters allowed outside quotes. */
const PLAIN_CHAR = /^[\w./:@%+=,-]$/u;
const WORD_CHAR = /^\w$/u;
/** Inside double quotes these still expand. */
const DOUBLE_QUOTED_UNSAFE = /[$`\\!]/u;

/** Programs whose first argument picks what they do, so a rule covers one subcommand. */
const SUBCOMMAND_PROGRAMS = new Set([
  "brew",
  "bun",
  "cargo",
  "deno",
  "docker",
  "gh",
  "git",
  "go",
  "just",
  "kubectl",
  "make",
  "mise",
  "npm",
  "pip",
  "pip3",
  "pnpm",
  "poetry",
  "swift",
  "uv",
  "yarn",
]);

/** Subcommands that run whatever their arguments or config say. */
const UNSAFE_SUBCOMMANDS: Record<string, readonly string[]> = {
  git: [
    "config",
    "submodule",
    "filter-branch",
    "bisect",
    "difftool",
    "mergetool",
    "rebase",
    "credential",
    "daemon",
  ],
  npm: ["exec", "x"],
  pnpm: ["dlx", "exec"],
  yarn: ["dlx", "exec"],
  bun: ["x", "exec"],
  uv: ["run", "tool"],
  docker: ["run", "exec"],
  // api does whatever its arguments say; the rest change what other gh commands
  // do or reveal the login's token.
  gh: ["api", "alias", "extension", "ext", "config", "auth"],
};

/**
 * gh commands that are a group and an action (gh pr merge, gh issue edit). A
 * rule for one covers that action only, so allowing gh pr review never allows
 * gh pr merge.
 */
const GH_GROUPS = new Set([
  "attestation",
  "cache",
  "codespace",
  "gist",
  "gpg-key",
  "issue",
  "label",
  "org",
  "pr",
  "project",
  "release",
  "repo",
  "ruleset",
  "run",
  "search",
  "secret",
  "ssh-key",
  "variable",
  "workflow",
]);

/** Programs that run code from their arguments; approving one run never generalizes. */
const NEVER_GENERALIZE = new Set([
  ".",
  "awk",
  "bash",
  "builtin",
  "bunx",
  "command",
  "csh",
  "curl",
  "dash",
  "doas",
  "env",
  "eval",
  "exec",
  "find",
  "fish",
  "gawk",
  "ksh",
  "lua",
  "nc",
  "nice",
  // zsh's precommand modifiers, like command and exec: a rule for one would cover any command after it.
  "nocorrect",
  "node",
  "noglob",
  "nohup",
  "npx",
  "open",
  "osascript",
  "perl",
  "php",
  "python",
  "python2",
  "python3",
  "rsync",
  "ruby",
  "scp",
  "sed",
  "sh",
  "source",
  "ssh",
  "sudo",
  "tcsh",
  "time",
  "timeout",
  "watch",
  "wget",
  "xargs",
  "zsh",
]);

/**
 * Builtins and programs that print variables, the human's tokens among them:
 * commands run with the human's own environment. What they print is masked,
 * but they still always ask: no rule covers them and they never count as
 * only looking.
 */
const PRINTS_VARIABLES = new Set([
  "compgen",
  "declare",
  "env",
  "export",
  "float",
  "integer",
  "local",
  "printenv",
  "readonly",
  "set",
  "typeset",
]);
/** ps -E, or BSD-style e as in ps eww, adds every process's environment. */
const PS_ENVIRONMENT = /^(?:-[A-Za-z]*E|[A-Za-z]*e)[A-Za-z]*$/u;

/** Whether a command prints the environment (env, printenv, set, export, declare -x, ps eww). */
export function printsEnvironment(command: string) {
  const [program = "", ...args] = plainWords(command.trim()) ?? [];
  return (
    PRINTS_VARIABLES.has(program) ||
    (program === "ps" && args.some((arg) => PS_ENVIRONMENT.test(arg)))
  );
}

/**
 * Splits a command into its words, or returns null when it has anything beyond
 * plain words and harmless quotes.
 */
export function plainWords(command: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  for (let i = 0; i < command.length; i++) {
    const char = command[i] ?? "";
    if (char === " " || char === "\t") {
      if (inWord) {
        words.push(word);
        word = "";
        inWord = false;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      const end = command.indexOf(char, i + 1);
      const inner = end === -1 ? null : command.slice(i + 1, end);
      if (
        inner === null ||
        (char === '"' && DOUBLE_QUOTED_UNSAFE.test(inner))
      ) {
        return null;
      }
      word += inner;
      inWord = true;
      i = end;
      continue;
    }
    // Git revisions (HEAD~1, HEAD^): zsh leaves ~ and ^ alone right after a word character.
    const revisionSuffix =
      (char === "~" || char === "^") && WORD_CHAR.test(command[i - 1] ?? "");
    // zsh expands a word that starts with = (=cmd, =(…)).
    if (
      !(PLAIN_CHAR.test(char) || revisionSuffix) ||
      (char === "=" && !inWord)
    ) {
      return null;
    }
    word += char;
    inWord = true;
  }
  if (inWord) {
    words.push(word);
  }
  return words;
}

/**
 * Flags that make git's history commands write a file (--output), read outside
 * the repo (--no-index) or run a program (--ext-diff). Matched by prefix in
 * case a git version accepts them abbreviated.
 */
const UNSAFE_HISTORY_FLAG = /^--(?:out|no-ind|ext)/u;
/**
 * git diff given a path outside the repo (or run outside one) quietly becomes
 * --no-index and prints any file, so history commands keep to relative paths.
 */
const viewsHistory = (args: string[]) =>
  args.every(
    (arg) =>
      !(
        UNSAFE_HISTORY_FLAG.test(arg) ||
        arg.startsWith("/") ||
        arg.split("/").includes("..")
      )
  );
const BRANCH_LISTING_FLAGS = new Set([
  "--show-current",
  "--list",
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
]);
const flagsOf = (args: string[]) => args.filter((arg) => arg.startsWith("-"));
/** ls-remote's flags that only filter what it prints; --upload-pack would run a program. */
const LS_REMOTE_FLAGS = new Set([
  "--heads",
  "--tags",
  "--branches",
  "--refs",
  "--symref",
  "-h",
  "-t",
  "-b",
  "-q",
  "--quiet",
]);
/** git grep -O (--open-files-in-pager) runs a program; --no-index searches outside the repo. */
const GREP_RUNS_OR_ESCAPES = /^(?:--op|--no-in|-[a-zA-Z]*O)/u;
/** blame --contents prints a file of its choosing; -S reads revisions from one. */
const BLAME_READS_FILE = /^(?:--contents|-S$|--ignore-revs-file)/u;
const READ_ONLY_GIT: Record<string, (args: string[]) => boolean> = {
  status: () => true,
  "rev-parse": () => true,
  branch: (args) => args.every((arg) => BRANCH_LISTING_FLAGS.has(arg)),
  log: viewsHistory,
  diff: viewsHistory,
  show: viewsHistory,
  "rev-list": viewsHistory,
  "merge-base": viewsHistory,
  "for-each-ref": viewsHistory,
  "show-ref": viewsHistory,
  "ls-files": viewsHistory,
  "ls-tree": viewsHistory,
  describe: viewsHistory,
  shortlog: viewsHistory,
  "cat-file": ([flag = "", object, ...rest]) =>
    ["-t", "-s", "-p", "-e"].includes(flag) &&
    object !== undefined &&
    rest.length === 0,
  blame: (args) =>
    viewsHistory(args) && !args.some((arg) => BLAME_READS_FILE.test(arg)),
  grep: (args) =>
    viewsHistory(args) && !args.some((arg) => GREP_RUNS_OR_ESCAPES.test(arg)),
  remote: (args) => args.every((arg) => arg === "-v" || arg === "--verbose"),
  // Asks origin what it has; nothing is fetched or written.
  "ls-remote": (args) =>
    (args.find((arg) => !arg.startsWith("-")) ?? "origin") === "origin" &&
    flagsOf(args).every((flag) => LS_REMOTE_FLAGS.has(flag)),
};

/** What a read that names paths needs to know about where the command runs. */
export type Place = {
  /** Whether a path (relative to where the command runs, or absolute) really leads inside the bot's workspace, symlinks followed. */
  inWorkspace: (path: string) => boolean;
  /** Whether a path really leads into a folder of installed toolchains (Homebrew, version managers). */
  inToolFolder: (path: string) => boolean;
};

/**
 * Programs that print files or list folders, with the flags they may take
 * (each only changes the printing) and the flags that take a count.
 */
const VIEWERS: Record<string, { flags: RegExp; counts?: readonly string[] }> = {
  cat: { flags: /^-[benstuv]+$/u },
  head: { flags: /^-(?:\d+|[nc]\d+)$/u, counts: ["-n", "-c"] },
  tail: { flags: /^-(?:[+-]?\d+|[nc][+-]?\d+|r)$/u, counts: ["-n", "-c"] },
  wc: { flags: /^-[clmw]+$/u },
  ls: { flags: /^-[@%,1A-Za-z]+$/u },
};
const COUNT = /^[+-]?\d+$/u;

/**
 * Reading files inside the workspace is what read_file does, so cat, head,
 * tail and wc may. ls may also list where toolchains are installed: the
 * listing only names software. Everything else outside the workspace asks.
 */
function viewsFiles(program: string, args: string[], place: Place) {
  const viewer = VIEWERS[program];
  if (!viewer) {
    return false;
  }
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (viewer.counts?.includes(arg)) {
      if (!COUNT.test(args[i + 1] ?? "")) {
        return false;
      }
      i += 1;
    } else if (arg.startsWith("-")) {
      if (!viewer.flags.test(arg)) {
        return false;
      }
    } else {
      paths.push(arg);
    }
  }
  if (program === "ls") {
    return paths.every(
      (path) => place.inWorkspace(path) || place.inToolFolder(path)
    );
  }
  // With no file they'd wait on input that never comes.
  return paths.length > 0 && paths.every((path) => place.inWorkspace(path));
}

/** zsh builtins that only say where a program is or what a name means. */
const LOOKUPS = new Set(["which", "whence", "where", "type"]);

/**
 * --web (or -w, alone or in a cluster like -wR) opens the human's browser.
 * Everything else these commands take only changes what they print.
 */
const OPENS_BROWSER = /^(?:--web(?:=|$)|-[a-zA-Z]*w)/u;
export const viewsGitHub = (args: string[]) =>
  args.every((arg) => !OPENS_BROWSER.test(arg));
/** gh commands that only read pull requests, checks, runs and issues. */
const READ_ONLY_GH: Record<string, readonly string[]> = {
  pr: ["list", "view", "diff", "checks", "status"],
  run: ["list", "view"],
  issue: ["list", "view", "status"],
  label: ["list"],
};

/**
 * Whether a command only looks (git status, log, diff, ls-remote; gh pr view;
 * which; reading or listing the workspace), so it runs without asking. Reads
 * that name paths need `place`; without it they ask.
 */
export function readsOnly(command: string, place?: Place): boolean {
  if (printsEnvironment(command)) {
    return false;
  }
  const words = plainWords(command.trim()) ?? [];
  const [program = "", subcommand = "", ...args] = words;
  if (program === "pwd") {
    return subcommand === "";
  }
  if (LOOKUPS.has(program)) {
    return subcommand !== "";
  }
  if (program === "command") {
    return (
      (subcommand === "-v" || subcommand === "-V") &&
      args.length > 0 &&
      flagsOf(args).length === 0
    );
  }
  if (program === "gh") {
    const [action = "", ...rest] = args;
    return (
      READ_ONLY_GH[subcommand]?.includes(action) === true && viewsGitHub(rest)
    );
  }
  if (program === "git") {
    return READ_ONLY_GIT[subcommand]?.(args) === true;
  }
  return place !== undefined && viewsFiles(program, words.slice(1), place);
}

/** What "Always allow" would save for a command, or undefined when it can't be generalized safely. */
export function commandRuleFor(command: string): string | undefined {
  const [program, subcommand, action] = plainWords(command.trim()) ?? [];
  // A path program (./build.sh) is something a bot can rewrite after it's allowed.
  if (
    !program ||
    program.includes("/") ||
    NEVER_GENERALIZE.has(program) ||
    printsEnvironment(command)
  ) {
    return;
  }
  if (!SUBCOMMAND_PROGRAMS.has(program)) {
    return program;
  }
  if (
    !subcommand ||
    subcommand.startsWith("-") ||
    UNSAFE_SUBCOMMANDS[program]?.includes(subcommand)
  ) {
    return;
  }
  if (program === "gh" && GH_GROUPS.has(subcommand)) {
    return action && !action.startsWith("-")
      ? `gh ${subcommand} ${action}`
      : undefined;
  }
  return `${program} ${subcommand}`;
}

/**
 * Whether a saved rule covers this action. Rules are scoped: a rule saved for one
 * project's bots doesn't apply to another project, or to bots outside projects.
 */
export function ruleAllows(
  rule: { tool: string; match: string; scope?: string | null },
  request: { tool: string; detail: string; scope?: string | null }
): boolean {
  if (
    rule.tool !== request.tool ||
    (rule.scope ?? null) !== (request.scope ?? null)
  ) {
    return false;
  }
  if (request.tool !== "run_command") {
    return rule.match === request.detail.trim();
  }
  // Even a rule saved for ps never covers ps eww.
  if (printsEnvironment(request.detail)) {
    return false;
  }
  const words = plainWords(request.detail.trim());
  const ruleWords = rule.match.split(" ");
  return (
    words !== null && ruleWords.every((ruleWord, i) => words[i] === ruleWord)
  );
}
