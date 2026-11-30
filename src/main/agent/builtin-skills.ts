import { hostSkills, turnedOn } from "@/agent/host-skills";
import { isInstalled } from "@/env";
import type { Skill } from "@/shared/types";

// Skills that ship with the app, for tools bots can use when they're installed
// on this Mac. A bot sees one line each in its instructions (only for tools it
// can actually run, so nobody pays for the rest) and reads the body with
// read_skill when a task calls for it. A skill the human saved under the same
// name wins, and so does one on this Mac they turned on (see host-skills.ts).

type BuiltinSkill = Skill & {
  /** The command it teaches; the skill is offered only when it's on the PATH. */
  program: string;
};

const KITE = `# Kite (kt)

Kite turns quick saves into polished commits. Use it in repos whose history has \`[kite] save\` commits, or when the human asks for Kite.

## Before you start
- \`git status --short --branch\` and \`git log --oneline -n 12\` to see where things are.
- Stay on your branch. Don't run \`kt go\`: task bots already have their own branch.

## Commands
- \`kt\`: saves tracked and untracked changes as a \`[kite] save\` commit, without hooks. Use it instead of WIP commits. If something is staged, only that is saved.
- \`kt land --yes\`: rewrites the run of saves into a few clear local commits. Land before you report done, so the branch reads well. The tree must be clean; \`--allow-dirty\` stashes changes for the land and puts them back.
- \`kt undo\`: reverses the last save, or the last land (which needs a clean tree).

## Leave to the app or the human
- Never \`kt publish\`, \`kt pr\` or \`kt ship\`: they push and open pull requests. The app pushes your branch and opens the pull request, or the human does.
- Never \`--no-verify\` unless the human asks.

## When a land stops
- During a rebase, merge, cherry-pick or bisect, Kite refuses. Finish or abort Git's operation first.
- A hook that blocks the land restores your saves and leaves its edits unstaged: fix them, \`kt\`, then land again.
- If Kite can't plan the commits, \`kt land\` without \`--yes\` would wait for a message you can't type. Say so in your report instead.

After any kt command, check \`git log --oneline -n 5\` and say what changed.`;

const ACRE = `# Acre

Acre opens a branch, a remote branch or a pull request in its own Git workspace, with dependencies and build caches already in place, and gives the workspace back afterwards. It never commits, merges, pushes or runs the repo's hooks. Use it when the human asks, or to look at or test another branch or pull request without touching your own folder.

You already work in your own folder (a task bot's worktree, say): don't use Acre for your own task's branch. Your file tools only reach your own folder, so use Acre to run and inspect, not to edit.

## Run one command in another branch or pull request
\`acre -C <repo> <target> -- <program> [args...]\` runs it there and cleans up after, e.g. \`acre -C /path/to/repo pr:1842 -- npm test\`. Targets: a local branch, \`origin/feature\`, \`pr:1842\` (needs gh signed in), a pull request URL, or a worktree path. For a name that looks like a command, write \`branch:done\` or \`remote:origin/new\`.

## Keep a workspace across several commands
1. \`acre -C <repo> --json acquire <target> --holder agent:<your name>\`. Go on only if the JSON says \`"ok": true\`. Keep \`path\` and \`lease_id\`.
2. Point each command at that path (\`git -C <path> ...\`, \`npm --prefix <path> ...\`) or use \`acre -C <repo> <target> -- ...\`.
3. When done: \`acre --json release --lease-id <lease_id>\`. \`pooled\` means it went back to the pool; \`retained\` means something blocked that (read \`assessment.reasons\` and report it). Release every lease you take, once.

\`acre -C <repo> --json system inspect\` shows workspaces and leases; \`acre --version\` checks it's there.

## Stay safe
- An unknown target is an error. Check the name; never turn it into a new branch. Only \`--new --from <base>\` creates one, and only when the human wants a new branch.
- Pull requests from forks are untrusted: opening one doesn't mean running its code. Ask the human before running anything from it.
- Don't run \`acre setup\` (it edits the human's shell setup) or \`acre clean --yes\` (it deletes merged branches and workspaces); \`acre clean\` alone just shows what it would do.
- Never force a workspace back with \`git clean -fdx\` or by deleting Acre's state. Report what blocked it.`;

const BUILT_IN: readonly BuiltinSkill[] = [
  {
    id: "builtin:kite",
    name: "Kite",
    description:
      "Save work with kt and land it as clean commits, in repos that use Kite.",
    body: KITE,
    program: "kt",
    createdAt: 0,
  },
  {
    id: "builtin:acre",
    name: "Acre",
    description:
      "Open a branch or pull request in a ready Git workspace with acre and run commands there.",
    body: ACRE,
    program: "acre",
    createdAt: 0,
  },
];

/** The built-in skills whose command this Mac has, `installed` telling which. */
export const builtinSkills = (installed: (program: string) => boolean) =>
  BUILT_IN.filter((skill) => installed(skill.program)).map(
    ({ program: _program, ...skill }): Skill => skill
  );

/**
 * One list from saved skills, the ones on this Mac the human turned on, and
 * built-in ones. On a name clash the first wins in that order, and the list
 * keeps it too, so the prompt's cap cuts the human's own skills last.
 */
export function mergeSkills<
  Saved extends { name: string },
  Host extends { name: string },
  Builtin extends { name: string },
>(
  saved: readonly Saved[],
  host: readonly Host[],
  builtins: readonly Builtin[]
): (Saved | Host | Builtin)[] {
  const taken = new Set<string>();
  return [...saved, ...host, ...builtins].filter((skill) => {
    const name = skill.name.toLowerCase();
    if (taken.has(name)) {
      return false;
    }
    taken.add(name);
    return true;
  });
}

/** The skills bots can use now. `hostNames` are the ones on this Mac turned on in Settings; none means no scan at all. */
export async function usableSkills(
  saved: readonly Skill[],
  hostNames: readonly string[]
) {
  const host =
    hostNames.length > 0
      ? turnedOn((await hostSkills.current()).skills, hostNames)
      : [];
  return mergeSkills(saved, host, builtinSkills(isInstalled));
}
