// "Always allow" saves a rule for run_command, such as `npm test`, `git commit` or
// `ls`. A rule only ever covers plain commands: words of ordinary characters,
// plus quoted text with nothing the shell would expand. Anything zsh could turn
// into code or another path (globs and their qualifiers, $…, (…), a leading ~
// or =, ;, |, &, redirects, backticks) always asks again. A few read-only git
// and gh commands never ask at all.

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
  "node",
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
const READ_ONLY_GIT: Record<string, (args: string[]) => boolean> = {
  status: () => true,
  "rev-parse": () => true,
  branch: (args) => args.every((arg) => BRANCH_LISTING_FLAGS.has(arg)),
  log: viewsHistory,
  diff: viewsHistory,
  show: viewsHistory,
};

/**
 * --web (or -w, alone or in a cluster like -wR) opens the human's browser.
 * Everything else these commands take only changes what they print.
 */
const OPENS_BROWSER = /^(?:--web(?:=|$)|-[a-zA-Z]*w)/u;
const viewsGitHub = (args: string[]) =>
  args.every((arg) => !OPENS_BROWSER.test(arg));
/** gh commands that only read pull requests, checks, runs and issues. */
const READ_ONLY_GH: Record<string, readonly string[]> = {
  pr: ["list", "view", "diff", "checks", "status"],
  run: ["list", "view"],
  issue: ["list", "view", "status"],
  label: ["list"],
};

/** Whether a command only looks at the repo (git status, log, diff, gh pr view…), so it runs without asking. */
export function readsOnly(command: string): boolean {
  const [program, subcommand = "", ...args] = plainWords(command.trim()) ?? [];
  if (program === "pwd") {
    return subcommand === "";
  }
  if (program === "gh") {
    const [action = "", ...rest] = args;
    return (
      READ_ONLY_GH[subcommand]?.includes(action) === true && viewsGitHub(rest)
    );
  }
  return program === "git" && READ_ONLY_GIT[subcommand]?.(args) === true;
}

/** What "Always allow" would save for a command, or undefined when it can't be generalized safely. */
export function commandRuleFor(command: string): string | undefined {
  const [program, subcommand, action] = plainWords(command.trim()) ?? [];
  // A path program (./build.sh) is something a bot can rewrite after it's allowed.
  if (!program || program.includes("/") || NEVER_GENERALIZE.has(program)) {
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
  const words = plainWords(request.detail.trim());
  const ruleWords = rule.match.split(" ");
  return (
    words !== null && ruleWords.every((ruleWord, i) => words[i] === ruleWord)
  );
}
