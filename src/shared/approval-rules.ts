// "Always allow" saves a rule for run_command, such as `npm test`, `git commit` or
// `ls`. A rule only ever covers plain commands: words of ordinary characters,
// plus quoted text with nothing the shell would expand. Anything zsh could turn
// into code (globs and their qualifiers, $…, (…), ~, ;, |, &, redirects,
// backticks, a leading =) always asks again.

/** Characters allowed outside quotes. */
const PLAIN_CHAR = /^[\w./:@%+=,-]$/u;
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
};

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
    // zsh expands a word that starts with = (=cmd, =(…)).
    if (!PLAIN_CHAR.test(char) || (char === "=" && !inWord)) {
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

/** What "Always allow" would save for a command, or undefined when it can't be generalized safely. */
export function commandRuleFor(command: string): string | undefined {
  const [program, subcommand] = plainWords(command.trim()) ?? [];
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
