import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ChecksState } from "@/shared/policy";
import type { Changes } from "@/shared/types";
import { commandEnvironment } from "@/shell-env";

// Thin wrappers over git and the GitHub CLI for repos and task worktrees. They
// run with the human's own environment (see shell-env.ts), so git and gh see
// the tokens and settings the human's terminal has.

const run = promisify(execFile);
const ORIGIN_PREFIX = /^origin\//u;
const TRAILING_SLASH = /\/$/u;
/** https://github.com/acme/web/pull/12, or the same on a GitHub Enterprise host. */
const PR_URL =
  /^https:\/\/(?<host>[^/]+)\/(?<owner>[^/]+)\/(?<name>[^/]+)\/pull\/(?<number>\d+)/u;

async function git(
  cwd: string,
  args: string[],
  timeout = 60_000,
  maxBuffer = 10 * 1024 * 1024
) {
  const { env } = await commandEnvironment();
  const { stdout } = await run("git", args, { cwd, env, timeout, maxBuffer });
  return stdout.trim();
}

const refExists = (cwd: string, ref: string) =>
  succeeds(git(cwd, ["rev-parse", "--verify", "--quiet", ref]));

const succeeds = (promise: Promise<unknown>) =>
  promise.then(
    () => true,
    () => false
  );

/** The tail of a git error, which is where it says what went wrong. */
const failure = (error: unknown) =>
  error instanceof Error
    ? error.message.split("\n").slice(-3).join(" ")
    : String(error);

/**
 * The base a task branch keeps up with: origin's copy when the repo has one
 * (that's where pull requests merge), otherwise the local branch. `ref` is
 * spelled out in full, since a short name like origin/main can be stood in for
 * by a branch or tag a task makes; `name` is for people.
 */
async function baseRef(cwd: string, base: string) {
  const remote = `refs/remotes/origin/${base}`;
  return (await refExists(cwd, remote))
    ? { ref: remote, name: `origin/${base}` }
    : { ref: `refs/heads/${base}`, name: base };
}

/** Files git stopped on because both sides changed them, while a merge is underway. */
const conflictedFiles = (cwd: string) =>
  git(cwd, ["diff", "--name-only", "--diff-filter=U"]).then(
    (names) => (names ? names.split("\n") : []),
    () => []
  );

/** A task branch and its base changed the same lines, so nothing was merged. */
export class MergeConflictError extends Error {
  readonly files: string[];

  constructor(
    message: string,
    { files, ...options }: ErrorOptions & { files: string[] }
  ) {
    super(message, options);
    this.name = "MergeConflictError";
    this.files = files;
  }
}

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
  const { ref } = await baseRef(repo, base);
  // No upstream: a bare `git pull` in the worktree must not drag in base-branch commits.
  await git(repo, ["worktree", "add", "--no-track", "-b", branch, path, ref]);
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
  const exclude = [`^refs/heads/${base}`];
  if (await refExists(cwd, `refs/remotes/origin/${base}`)) {
    exclude.push(`^refs/remotes/origin/${base}`);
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
  const tip = await branchTip(repo, branch);
  return tip !== null && isAncestor(repo, tip, `refs/heads/${base}`);
}

/** How many commits the base has that the worktree's branch doesn't have yet. */
export async function commitsBehind(worktree: string, base: string) {
  const range = `HEAD..${(await baseRef(worktree, base)).ref}`;
  const count = await git(worktree, ["rev-list", "--count", range]).catch(
    () => "0"
  );
  return Number(count) || 0;
}

/**
 * The last commit the worktree's branch shares with its base, which is where
 * its own changes start. Merging the base in moves it forward. Null if git
 * can't tell (the base is gone, say).
 */
export async function forkPoint(worktree: string, base: string) {
  const { ref } = await baseRef(worktree, base);
  return git(worktree, ["merge-base", "HEAD", ref]).catch(() => null);
}

/** The files still in conflict when a merge is underway in the worktree, or null when none is. */
export async function mergeInProgress(worktree: string) {
  return (await refExists(worktree, "MERGE_HEAD"))
    ? conflictedFiles(worktree)
    : null;
}

export type BranchUpdate =
  | { kind: "current" }
  | { kind: "merged"; from: string; commits: number }
  | { kind: "conflicts"; from: string; commits: number; files: string[] };

/**
 * Merges the latest base into the worktree's branch: origin's copy, freshly
 * fetched, when there's a remote. It refuses while anything is uncommitted or
 * half merged, so no work in progress can be lost. A merge that stops on
 * conflicts stays in progress, to be resolved and committed (or aborted).
 */
export async function updateBranch(
  worktree: string,
  base: string
): Promise<BranchUpdate> {
  if (await mergeInProgress(worktree)) {
    throw new Error(
      "A merge is already in progress here. Resolve and commit it (git commit --no-edit), or back out with git merge --abort."
    );
  }
  if (await git(worktree, ["status", "--porcelain", "--untracked-files=no"])) {
    throw new Error(
      "There are uncommitted changes. Commit them first, then update."
    );
  }
  if (await remoteUrl(worktree)) {
    await git(worktree, ["fetch", "origin", base], 60_000).catch(
      (error: unknown) => {
        throw new Error(`Couldn't fetch ${base}: ${failure(error)}`, {
          cause: error,
        });
      }
    );
  }
  const { ref, name: from } = await baseRef(worktree, base);
  const commits = Number(
    await git(worktree, ["rev-list", "--count", `HEAD..${ref}`])
  );
  if (commits === 0) {
    return { kind: "current" };
  }
  try {
    // --ff overrides a merge.ff setting: fast-forward when there's no work yet, else a merge commit.
    await git(worktree, ["merge", "--ff", "--no-edit", ref]);
    return { kind: "merged", from, commits };
  } catch (error) {
    const files = await conflictedFiles(worktree);
    if (files.length > 0) {
      return { kind: "conflicts", from, commits, files };
    }
    // Anything else (a hook, commit signing, an untracked file in the way) backs out entirely.
    await git(worktree, ["merge", "--abort"]).catch(() => undefined);
    throw new Error(`The merge didn't go through: ${failure(error)}`, {
      cause: error,
    });
  }
}

/** The commit a branch points at, or null when there's no such branch. */
export function branchTip(cwd: string, branch: string) {
  return git(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}^{commit}`,
  ]).then(
    (sha) => sha || null,
    () => null
  );
}

/** Whether `commit` is `of` or comes before it. False when either is unknown here. */
export const isAncestor = (cwd: string, commit: string, of: string) =>
  succeeds(git(cwd, ["merge-base", "--is-ancestor", commit, of]));

/** How many commits `tip` has that aren't part of `merged`. */
export async function commitsNotIn(cwd: string, tip: string, merged: string) {
  const count = await git(cwd, [
    "rev-list",
    "--count",
    tip,
    `^${merged}`,
  ]).catch(() => "0");
  return Number(count) || 0;
}

/** Files with uncommitted changes in a worktree, new ones included. */
export async function uncommittedFiles(worktree: string) {
  const status = await git(worktree, ["status", "--porcelain", "-z"]).catch(
    () => ""
  );
  // Each entry is "XY path"; a rename adds its old path as the next entry, which isn't a change of its own.
  const entries = status.split("\0").filter(Boolean);
  const files: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? "";
    files.push(entry.slice(3));
    if (entry.startsWith("R") || entry.startsWith("C")) {
      i++;
    }
  }
  return files;
}

/** Fetches a pull request's head from origin (it stays fetchable after a merge), so it can be compared locally. */
export async function fetchPullRequestHead(cwd: string, url: string) {
  const number = PR_URL.exec(url)?.groups?.number;
  if (number) {
    await git(
      cwd,
      ["fetch", "origin", `refs/pull/${number}/head`],
      60_000
    ).catch(() => undefined);
  }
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

const gh = async (cwd: string, args: string[], timeout = 30_000) => {
  const { env } = await commandEnvironment();
  return (await run("gh", args, { cwd, env, timeout })).stdout.trim();
};

/**
 * Whether a pull request is "OPEN", "MERGED" or "CLOSED", and its head: the
 * commit it would merge, or for a merged one, the commit it merged. Null when
 * gh can't tell.
 */
export async function pullRequestState(cwd: string, url: string) {
  try {
    const { state, headRefOid } = JSON.parse(
      await gh(cwd, ["pr", "view", url, "--json", "state,headRefOid"])
    ) as { state?: string; headRefOid?: string };
    return state === "OPEN" || state === "MERGED" || state === "CLOSED"
      ? { state, head: headRefOid ?? null }
      : null;
  } catch {
    return null;
  }
}

type MergeMethod = "squash" | "merge" | "rebase";
const MERGE_METHODS: readonly MergeMethod[] = ["squash", "merge", "rebase"];

/**
 * How the repo merges pull requests: the method GitHub offers the viewer by
 * default when the repo allows it, otherwise the first one it allows.
 */
export async function repoMergeMethod(cwd: string): Promise<MergeMethod> {
  try {
    const info = JSON.parse(
      await gh(cwd, [
        "repo",
        "view",
        "--json",
        "viewerDefaultMergeMethod,squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed",
      ])
    ) as {
      viewerDefaultMergeMethod?: string;
      squashMergeAllowed?: boolean;
      mergeCommitAllowed?: boolean;
      rebaseMergeAllowed?: boolean;
    };
    const allowed: Record<MergeMethod, boolean> = {
      squash: info.squashMergeAllowed !== false,
      merge: info.mergeCommitAllowed !== false,
      rebase: info.rebaseMergeAllowed !== false,
    };
    const preferred = MERGE_METHODS.find(
      (method) => method === info.viewerDefaultMergeMethod?.toLowerCase()
    );
    return preferred && allowed[preferred]
      ? preferred
      : (MERGE_METHODS.find((method) => allowed[method]) ?? "merge");
  } catch {
    return "merge";
  }
}

/**
 * Merges a pull request on GitHub the way the repo merges, but only while its
 * head is `sha`: GitHub refuses if anything was pushed since. Returns the
 * method used.
 */
export async function mergePullRequest(cwd: string, url: string, sha: string) {
  const method = await repoMergeMethod(cwd);
  try {
    await gh(
      cwd,
      ["pr", "merge", url, `--${method}`, "--match-head-commit", sha],
      120_000
    );
    return method;
  } catch (error) {
    throw new Error(`gh couldn't merge the pull request: ${failure(error)}`, {
      cause: error,
    });
  }
}

/** A pull request's head, and the checks GitHub rolled up for one exact commit, in one query. */
const CHECKS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $sha: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { headRefOid }
    object(oid: $sha) { ... on Commit { committedDate statusCheckRollup { state } } }
  }
}`;

/** How long a pushed commit gets for its CI to show up before "no checks" means there are none. */
const CI_START_MS = 2 * 60_000;

const ROLLUP: Record<string, ChecksState> = {
  SUCCESS: "pass",
  FAILURE: "fail",
  ERROR: "fail",
  PENDING: "pending",
  EXPECTED: "pending",
};

/**
 * Where the checks stand for one commit of a pull request (the one the chief
 * approved), as GitHub rolls them up, along with the pull request's head right
 * now. A commit without any checks passes, as it would on GitHub, once its CI
 * has had a couple of minutes to start. Those count from `approvedAt` when
 * that's later than the commit: approving needed the commit to be the pull
 * request's head, so it had been pushed by then, whereas a commit made long
 * before its push has a commit time that says nothing about when CI began.
 * Null when gh can't tell.
 */
export async function pullRequestChecks(
  cwd: string,
  url: string,
  sha: string,
  approvedAt = 0
): Promise<{ head: string; checks: ChecksState } | null> {
  const parts = PR_URL.exec(url)?.groups;
  if (!parts) {
    return null;
  }
  const { host = "", owner = "", name = "", number = "" } = parts;
  try {
    const answer = JSON.parse(
      await gh(cwd, [
        "api",
        "graphql",
        ...(host === "github.com" ? [] : ["--hostname", host]),
        "-f",
        `query=${CHECKS_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${number}`,
        "-f",
        `sha=${sha}`,
      ])
    ) as {
      data?: {
        repository?: {
          pullRequest?: { headRefOid?: string } | null;
          object?: {
            committedDate?: string;
            statusCheckRollup?: { state?: string } | null;
          } | null;
        } | null;
      };
    };
    const repository = answer.data?.repository;
    const head = repository?.pullRequest?.headRefOid;
    if (!head) {
      return null;
    }
    const commit = repository.object;
    const state = commit?.statusCheckRollup?.state;
    if (state) {
      // Anything GitHub adds later reads as still pending, never as passing.
      return { head, checks: ROLLUP[state] ?? "pending" };
    }
    const committed = Date.parse(commit?.committedDate ?? "") || 0;
    const age = Date.now() - Math.max(committed, approvedAt);
    return { head, checks: age < CI_START_MS ? "pending" : "pass" };
  } catch {
    return null;
  }
}

/**
 * Whether GitHub can merge a pull request: "conflicts" with its base, "behind"
 * a base the repo requires it to be level with, "unknown" while GitHub is
 * still working it out (it does that lazily, and asking starts it), or
 * "other" for anything else (a review the repo requires, say).
 */
export async function pullRequestMergeability(
  cwd: string,
  url: string
): Promise<"conflicts" | "behind" | "unknown" | "other"> {
  try {
    const { mergeable, mergeStateStatus } = JSON.parse(
      await gh(cwd, ["pr", "view", url, "--json", "mergeable,mergeStateStatus"])
    ) as { mergeable?: string; mergeStateStatus?: string };
    if (mergeable === "CONFLICTING" || mergeStateStatus === "DIRTY") {
      return "conflicts";
    }
    if (mergeable === "UNKNOWN" || mergeStateStatus === "UNKNOWN") {
      return "unknown";
    }
    return mergeStateStatus === "BEHIND" ? "behind" : "other";
  } catch {
    // gh couldn't ask: as good as not knowing yet.
    return "unknown";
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
    (error: unknown) => {
      throw new Error(`Couldn't push the branch: ${failure(error)}`, {
        cause: error,
      });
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
        env: (await commandEnvironment()).env,
        timeout: 60_000,
      }
    );
    return stdout.trim().split("\n").pop() ?? "";
  } catch (error) {
    throw new Error(`gh couldn't open the pull request: ${failure(error)}`, {
      cause: error,
    });
  }
}

const PATCH_LIMIT = 400_000;
/** Room for a big generated file in a diff; what the views show is cut to PATCH_LIMIT. */
const DIFF_BUFFER = 256 * 1024 * 1024;
const TAB = "\t";

/**
 * Everything changed since `base` (a commit, or HEAD for just uncommitted
 * work), including untracked files. With `to`, exactly the commits from `base`
 * to `to` instead, leaving out anything uncommitted: a review of one revision.
 */
export async function changesSince(
  cwd: string,
  base: string,
  to?: string
): Promise<Changes> {
  const range = to ? [base, to] : [base];
  const [numstat, patch, log, untracked] = await Promise.all([
    git(cwd, ["diff", "--numstat", ...range]),
    git(
      cwd,
      ["diff", "--no-color", "--no-ext-diff", ...range],
      60_000,
      DIFF_BUFFER
    ),
    base === "HEAD"
      ? Promise.resolve("")
      : git(cwd, ["log", "--format=%h%x09%s", `${base}..${to ?? "HEAD"}`]),
    to
      ? Promise.resolve("")
      : git(cwd, ["ls-files", "--others", "--exclude-standard"]),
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
 * Merges a task's work (its branch, or exactly the commit that was approved)
 * into the base branch in the main checkout. Refuses when the checkout has
 * other work in progress, and backs out cleanly on conflicts (throwing a
 * MergeConflictError that names the files).
 */
export async function mergeIntoBase(
  repo: string,
  revision: string,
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
    await git(repo, ["merge", "--no-ff", "-m", message, revision]);
  } catch (error) {
    const files = await conflictedFiles(repo);
    await git(repo, ["merge", "--abort"]).catch(() => undefined);
    if (files.length > 0) {
      throw new MergeConflictError(
        `${revision} conflicts with ${base} in ${files.join(", ")}.`,
        { cause: error, files }
      );
    }
    throw new Error(`The merge didn't go through: ${failure(error)}`, {
      cause: error,
    });
  }
}

/**
 * A checkout of exactly `commit` in its own folder, for checking what was
 * approved rather than a worktree its bot may still be changing. The
 * worktree's ignored files (installed dependencies, build caches) are cloned
 * in, copy-on-write, so the checks find what they'd find there, and whatever
 * they write stays in the copy.
 */
export async function isolatedCheckout(
  repo: string,
  worktree: string,
  commit: string,
  path: string
) {
  await removeCheckout(repo, path);
  await git(repo, ["worktree", "add", "--detach", path, commit]);
  const ignored = await git(worktree, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "-z",
  ]);
  for (const entry of ignored.split("\0")) {
    const relative = entry.replace(TRAILING_SLASH, "");
    const target = join(path, relative);
    if (!relative || existsSync(target)) {
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: one copy at a time keeps the disk calm.
    await mkdir(dirname(target), { recursive: true });
    await run("cp", ["-cR", join(worktree, relative), target], {
      timeout: 300_000,
    });
  }
}

/** Removes an isolated checkout, including one git no longer knows about. */
export async function removeCheckout(repo: string, path: string) {
  await git(repo, ["worktree", "remove", "--force", path]).catch(
    () => undefined
  );
  await rm(path, { recursive: true, force: true });
  await git(repo, ["worktree", "prune"]).catch(() => undefined);
}
