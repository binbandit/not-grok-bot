import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import type { Changes } from "@/shared/types";

// Thin wrappers over git and the GitHub CLI for repos and task worktrees.

const run = promisify(execFile);
const ORIGIN_PREFIX = /^origin\//u;

async function git(
  cwd: string,
  args: string[],
  timeout = 60_000,
  maxBuffer = 10 * 1024 * 1024
) {
  const { stdout } = await run("git", args, { cwd, timeout, maxBuffer });
  return stdout.trim();
}

const refExists = (cwd: string, ref: string) =>
  succeeds(git(cwd, ["rev-parse", "--verify", "--quiet", ref]));

const succeeds = (promise: Promise<unknown>) =>
  promise.then(
    () => true,
    () => false
  );

/** Reads a folder as a repo: its top level, a display name, and the branch work should branch from. */
export async function inspectRepo(path: string) {
  const root = await git(path, ["rev-parse", "--show-toplevel"]).catch(() => {
    throw new Error("That folder isn't a git repository.");
  });
  const remoteHead = await git(root, [
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]).catch(() => "");
  // Without origin/HEAD, prefer the usual default branches over whatever happens to be checked out.
  const local = await Promise.all(
    ["main", "master"].map((name) => refExists(root, `refs/heads/${name}`))
  );
  const current = await git(root, ["branch", "--show-current"]).catch(() => "");
  const baseBranch =
    remoteHead.replace(ORIGIN_PREFIX, "") ||
    (local[0] ? "main" : local[1] ? "master" : current) ||
    "main";
  return {
    root,
    name: basename(root),
    baseBranch,
    remote: await remoteUrl(root),
  };
}

/** Where `origin` points, or null for a repo with nowhere to push. */
export function remoteUrl(repo: string) {
  return git(repo, ["remote", "get-url", "origin"]).then(
    (url) => url || null,
    () => null
  );
}

/**
 * Starts a branch from the freshest base available, checked out in its own
 * worktree. Returns the commit it started from.
 */
export async function createWorktree(
  repo: string,
  branch: string,
  base: string,
  path: string
) {
  // Best effort: an offline or remote-less repo still works from the local base.
  await git(repo, ["fetch", "origin", base], 20_000).catch(() => undefined);
  const from = (await succeeds(
    git(repo, ["rev-parse", "--verify", "--quiet", `origin/${base}`])
  ))
    ? `origin/${base}`
    : base;
  // No upstream: a bare `git pull` in the worktree must not drag in base-branch commits.
  await git(repo, ["worktree", "add", "--no-track", "-b", branch, path, from]);
  return git(path, ["rev-parse", "HEAD"]);
}

export async function removeWorktree(
  repo: string,
  path: string,
  branch: string
) {
  await git(repo, ["worktree", "remove", "--force", path]).catch(
    () => undefined
  );
  await git(repo, ["worktree", "prune"]).catch(() => undefined);
  await git(repo, ["branch", "-D", branch]).catch(() => undefined);
}

/**
 * Commits on a branch that aren't on the base branch yet, locally or upstream.
 * Pulling or merging the base branch in adds none; only the task's own work counts.
 */
export async function unmergedCommits(cwd: string, tip: string, base: string) {
  const exclude = [`^${base}`];
  if (await refExists(cwd, `refs/remotes/origin/${base}`)) {
    exclude.push(`^origin/${base}`);
  }
  const count = await git(cwd, ["rev-list", "--count", tip, ...exclude]).catch(
    () => "0"
  );
  return Number(count) || 0;
}

/** True when the worktree's branch has work of its own that isn't merged yet. */
export async function hasNewCommits(worktree: string, base: string) {
  return (await unmergedCommits(worktree, "HEAD", base)) > 0;
}

/**
 * True when a branch that once had work of its own (`hadWork`) is now entirely
 * on the base branch, i.e. it was merged. A branch that never had its own work
 * isn't "merged" just because it matches the base.
 */
export async function isMergedLocally(
  repo: string,
  branch: string,
  base: string,
  hadWork: boolean
) {
  if (!hadWork) {
    return false;
  }
  const tip = await git(repo, [
    "rev-parse",
    "--verify",
    "--quiet",
    branch,
  ]).catch(() => "");
  return (
    tip !== "" &&
    succeeds(git(repo, ["merge-base", "--is-ancestor", tip, base]))
  );
}

/** True when the worktree has no uncommitted or untracked changes. */
export async function isClean(worktree: string) {
  return (await git(worktree, ["status", "--porcelain"])) === "";
}

/** Whether a branch name is used locally or on origin already. */
export async function branchTaken(repo: string, branch: string) {
  const [local, remote] = await Promise.all([
    refExists(repo, `refs/heads/${branch}`),
    refExists(repo, `refs/remotes/origin/${branch}`),
  ]);
  return local || remote;
}

/** "OPEN", "MERGED" or "CLOSED", or null when gh can't tell. */
export async function pullRequestState(cwd: string, url: string) {
  try {
    const { stdout } = await run(
      "gh",
      ["pr", "view", url, "--json", "state", "--jq", ".state"],
      { cwd, timeout: 30_000 }
    );
    return stdout.trim() as "OPEN" | "MERGED" | "CLOSED";
  } catch {
    return null;
  }
}

/** Pushes the task branch and opens a pull request into the base branch. Returns its URL. */
export async function openPullRequest(
  worktree: string,
  branch: string,
  base: string,
  title: string,
  body: string
) {
  const dirty = await git(worktree, ["status", "--porcelain"]);
  if (dirty) {
    throw new Error("There are uncommitted changes. Commit them first.");
  }
  if (!(await hasNewCommits(worktree, base))) {
    throw new Error(`The branch has no commits ahead of ${base} yet.`);
  }
  await git(worktree, ["push", "-u", "origin", branch], 120_000).catch(
    (error: Error) => {
      throw new Error(
        `Couldn't push the branch: ${error.message.split("\n").slice(-3).join(" ")}`
      );
    }
  );
  try {
    const { stdout } = await run(
      "gh",
      [
        "pr",
        "create",
        "--base",
        base,
        "--head",
        branch,
        "--title",
        title,
        "--body",
        body,
      ],
      {
        cwd: worktree,
        timeout: 60_000,
      }
    );
    return stdout.trim().split("\n").pop() ?? "";
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `gh couldn't open the pull request: ${detail.split("\n").slice(-3).join(" ")}`,
      { cause: error }
    );
  }
}

const PATCH_LIMIT = 400_000;
/** Room for a big generated file in a diff; what the views show is cut to PATCH_LIMIT. */
const DIFF_BUFFER = 256 * 1024 * 1024;
const TAB = "\t";

/** Everything changed since `base` (a commit, or HEAD for just uncommitted work), including untracked files. */
export async function changesSince(
  cwd: string,
  base: string
): Promise<Changes> {
  const [numstat, patch, log, untracked] = await Promise.all([
    git(cwd, ["diff", "--numstat", base]),
    git(
      cwd,
      ["diff", "--no-color", "--no-ext-diff", base],
      60_000,
      DIFF_BUFFER
    ),
    base === "HEAD"
      ? Promise.resolve("")
      : git(cwd, ["log", "--format=%h%x09%s", `${base}..HEAD`]),
    git(cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);
  const lines = (text: string) => (text ? text.split("\n") : []);
  return {
    commits: lines(log).map((line) => {
      const [hash = "", ...subject] = line.split(TAB);
      return { hash, subject: subject.join(TAB) };
    }),
    files: lines(numstat).map((line) => {
      const [added = "0", removed = "0", ...path] = line.split(TAB);
      // Binary files report "-" for both counts.
      return {
        path: path.join(TAB),
        added: Number(added) || 0,
        removed: Number(removed) || 0,
      };
    }),
    untracked: lines(untracked),
    patch: patch.slice(0, PATCH_LIMIT),
    truncated: patch.length > PATCH_LIMIT,
  };
}

/**
 * Merges a task branch into the base branch in the main checkout. Refuses when
 * the checkout has other work in progress, and backs out cleanly on conflicts.
 */
export async function mergeIntoBase(
  repo: string,
  branch: string,
  base: string,
  message: string
) {
  const current = await git(repo, ["branch", "--show-current"]);
  if (current !== base) {
    throw new Error(
      `Your checkout is on ${current || "a detached HEAD"}, not ${base}. Switch to ${base} first.`
    );
  }
  if (await git(repo, ["status", "--porcelain", "--untracked-files=no"])) {
    throw new Error(
      "Your checkout has uncommitted changes. Commit or stash them first."
    );
  }
  try {
    await git(repo, ["merge", "--no-ff", "-m", message, branch]);
  } catch (error) {
    const conflicted = await git(repo, [
      "diff",
      "--name-only",
      "--diff-filter=U",
    ]).catch(() => "");
    await git(repo, ["merge", "--abort"]).catch(() => undefined);
    if (conflicted) {
      throw new Error(
        `The branch conflicts with ${base} in ${conflicted.split("\n").join(", ")}. Ask the chief to have it rebased.`,
        {
          cause: error,
        }
      );
    }
    const detail =
      error instanceof Error
        ? error.message.split("\n").slice(-3).join(" ")
        : String(error);
    throw new Error(`The merge didn't go through: ${detail}`, { cause: error });
  }
}
