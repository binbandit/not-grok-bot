import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changesSince,
  commitsBehind,
  createWorktree,
  forkPoint,
  hasNewCommits,
  inspectRepo,
  isMergedLocally,
  MergeConflictError,
  mergeInProgress,
  mergeIntoBase,
  mergePullRequest,
  openPullRequest,
  pullRequestChecks,
  pullRequestState,
  removeWorktree,
  updateBranch,
} from "@/git";
import { taskSlug } from "@/projects";

const scratch = mkdtempSync(join(tmpdir(), "ngb-git-"));
const repo = join(scratch, "repo");
const worktree = join(scratch, "worktrees", "add-greeting");
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { cwd, encoding: "utf8" }
  ).trim();

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A new repo on main with one committed file. */
function initRepo(name: string, file: string, content: string) {
  const path = join(scratch, name);
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  writeFileSync(join(path, file), content);
  git(path, "add", ".");
  git(path, "commit", "-qm", "init");
  return path;
}

/** Writes a file and commits it. */
function commitFile(cwd: string, file: string, content: string) {
  writeFileSync(join(cwd, file), content);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", `edit ${file}`);
}

test("a task branch counts as merged only once its own work lands on the base branch", async () => {
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "README.md"), "hello\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");

  expect(await inspectRepo(repo)).toMatchObject({
    name: "repo",
    baseBranch: "main",
  });

  await createWorktree(repo, "ngb/add-greeting", "main", worktree);
  // No work yet: the branch matches main, but that isn't "merged".
  expect(await hasNewCommits(worktree, "main")).toBe(false);
  expect(await isMergedLocally(repo, "ngb/add-greeting", "main", false)).toBe(
    false
  );

  // Pulling newer main into the branch adds no work of its own (the reviewer's false-merge case).
  writeFileSync(join(repo, "CHANGELOG.md"), "1.0\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "changelog");
  git(worktree, "merge", "-q", "--ff-only", "main");
  expect(await hasNewCommits(worktree, "main")).toBe(false);

  writeFileSync(join(worktree, "greeting.txt"), "hi\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", "add greeting");
  expect(await hasNewCommits(worktree, "main")).toBe(true);
  expect(await isMergedLocally(repo, "ngb/add-greeting", "main", true)).toBe(
    false
  );

  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "ngb/add-greeting");
  expect(await isMergedLocally(repo, "ngb/add-greeting", "main", true)).toBe(
    true
  );
  expect(await hasNewCommits(worktree, "main")).toBe(false);

  await removeWorktree(repo, worktree, "ngb/add-greeting");
  expect(existsSync(worktree)).toBe(false);
  expect(git(repo, "branch", "--list", "ngb/add-greeting")).toBe("");
});

test("a task branch ships as a pull request, and its state is read back from gh", async () => {
  const origin = join(scratch, "origin.git");
  const shipRepo = join(scratch, "ship");
  const shipTree = join(scratch, "worktrees", "ship-docs");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["init", "-q", "-b", "main", shipRepo]);
  writeFileSync(join(shipRepo, "README.md"), "ship\n");
  git(shipRepo, "add", ".");
  git(shipRepo, "commit", "-qm", "init");
  git(shipRepo, "remote", "add", "origin", origin);
  git(shipRepo, "push", "-q", "origin", "main");

  // A stand-in for the GitHub CLI: "pr create" prints a URL, "pr view" reports whatever state.txt says.
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "state.txt"), "OPEN");
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nif [ "$2" = "create" ]; then echo "https://github.com/acme/ship/pull/7"; else cat "${join(bin, "state.txt")}"; fi\n`
  );
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;

  await createWorktree(shipRepo, "ngb/ship-docs", "main", shipTree);
  await expect(
    openPullRequest(shipTree, "ngb/ship-docs", "main", "Docs", "Body")
  ).rejects.toThrow("no commits ahead");
  writeFileSync(join(shipTree, "DOCS.md"), "docs\n");
  await expect(
    openPullRequest(shipTree, "ngb/ship-docs", "main", "Docs", "Body")
  ).rejects.toThrow("uncommitted");
  git(shipTree, "add", ".");
  git(shipTree, "commit", "-qm", "docs");

  expect(
    await openPullRequest(shipTree, "ngb/ship-docs", "main", "Docs", "Body")
  ).toBe("https://github.com/acme/ship/pull/7");
  expect(
    execFileSync("git", ["ls-remote", origin, "ngb/ship-docs"], {
      encoding: "utf8",
    })
  ).toContain("refs/heads/ngb/ship-docs");
  expect(
    await pullRequestState(shipTree, "https://github.com/acme/ship/pull/7")
  ).toBe("OPEN");
  writeFileSync(join(bin, "state.txt"), "MERGED");
  expect(
    await pullRequestState(shipTree, "https://github.com/acme/ship/pull/7")
  ).toBe("MERGED");
});

test("merging a task branch locally checks the checkout first and backs out of conflicts", async () => {
  const local = join(scratch, "local");
  execFileSync("git", ["init", "-q", "-b", "main", local]);
  writeFileSync(join(local, "notes.md"), "one\n");
  git(local, "add", ".");
  git(local, "commit", "-qm", "init");

  const tree = join(scratch, "worktrees", "edit-notes");
  await createWorktree(local, "ngb/edit-notes", "main", tree);
  writeFileSync(join(tree, "notes.md"), "two\n");
  git(tree, "commit", "-qam", "edit notes");

  writeFileSync(join(local, "notes.md"), "dirty\n");
  await expect(
    mergeIntoBase(local, "ngb/edit-notes", "main", "Merge")
  ).rejects.toThrow("uncommitted changes");
  git(local, "commit", "-qam", "conflicting edit");
  await expect(
    mergeIntoBase(local, "ngb/edit-notes", "main", "Merge")
  ).rejects.toThrow("conflicts with main in notes.md");
  expect(git(local, "status", "--porcelain")).toBe("");

  git(local, "reset", "-q", "--hard", "HEAD~1");
  await mergeIntoBase(local, "ngb/edit-notes", "main", "Merge edit-notes");
  expect(await isMergedLocally(local, "ngb/edit-notes", "main", true)).toBe(
    true
  );
});

test("a task branch counts how far main has moved on, and updating brings it level", async () => {
  const local = initRepo("behind", "notes.md", "one\n");
  const tree = join(scratch, "worktrees", "behind-task");
  await createWorktree(local, "ngb/behind-task", "main", tree);
  expect(await commitsBehind(tree, "main")).toBe(0);
  expect(await updateBranch(tree, "main")).toEqual({ kind: "current" });

  commitFile(local, "a.md", "a\n");
  commitFile(local, "b.md", "b\n");
  expect(await commitsBehind(tree, "main")).toBe(2);

  // Nothing of its own yet: the branch fast-forwards and still has no work to merge.
  expect(await updateBranch(tree, "main")).toEqual({
    kind: "merged",
    from: "main",
    commits: 2,
  });
  expect(git(tree, "rev-parse", "HEAD")).toBe(git(local, "rev-parse", "main"));
  expect(await hasNewCommits(tree, "main")).toBe(false);

  commitFile(tree, "task.md", "task\n");
  commitFile(local, "c.md", "c\n");
  writeFileSync(join(tree, "task.md"), "half done\n");
  await expect(updateBranch(tree, "main")).rejects.toThrow("uncommitted");
  git(tree, "checkout", "--", "task.md");

  // With work of its own, main comes in as a merge commit and the work stays.
  expect(await updateBranch(tree, "main")).toMatchObject({
    kind: "merged",
    commits: 1,
  });
  expect(
    git(tree, "rev-list", "--parents", "-n1", "HEAD").split(" ")
  ).toHaveLength(3);
  expect(readFileSync(join(tree, "c.md"), "utf8")).toBe("c\n");
  expect(await commitsBehind(tree, "main")).toBe(0);
  expect(await hasNewCommits(tree, "main")).toBe(true);
  // A review starts where the branch last met main, so main's own files don't show up as the task's.
  const fork = await forkPoint(tree, "main");
  expect(fork).toBe(git(local, "rev-parse", "main"));
  const changes = await changesSince(tree, fork ?? "");
  expect(changes.files.map((file) => file.path)).toEqual(["task.md"]);
});

test("with a remote, updating fetches and merges origin's base", async () => {
  const origin = join(scratch, "behind-origin.git");
  const upstream = join(scratch, "behind-upstream");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const clone = initRepo("behind-clone", "notes.md", "one\n");
  git(clone, "remote", "add", "origin", origin);
  git(clone, "push", "-q", "origin", "main");
  const tree = join(scratch, "worktrees", "behind-remote");
  await createWorktree(clone, "ngb/behind-remote", "main", tree);

  // Someone else lands work on origin; this clone hasn't fetched it.
  execFileSync("git", ["clone", "-q", origin, upstream]);
  commitFile(upstream, "theirs.md", "theirs\n");
  git(upstream, "push", "-q", "origin", "main");
  expect(await commitsBehind(tree, "main")).toBe(0);

  expect(await updateBranch(tree, "main")).toEqual({
    kind: "merged",
    from: "origin/main",
    commits: 1,
  });
  expect(readFileSync(join(tree, "theirs.md"), "utf8")).toBe("theirs\n");
});

test("a conflicting update stays in progress until it's resolved, or backs out cleanly", async () => {
  const local = initRepo("clash", "notes.md", "one\n");
  const tree = join(scratch, "worktrees", "clash-task");
  await createWorktree(local, "ngb/clash-task", "main", tree);
  commitFile(tree, "notes.md", "two\n");
  const work = git(tree, "rev-parse", "HEAD");
  commitFile(local, "notes.md", "three\n");

  const refused = await mergeIntoBase(
    local,
    "ngb/clash-task",
    "main",
    "Merge"
  ).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(MergeConflictError);
  expect((refused as MergeConflictError).files).toEqual(["notes.md"]);

  expect(await updateBranch(tree, "main")).toEqual({
    kind: "conflicts",
    from: "main",
    commits: 1,
    files: ["notes.md"],
  });
  expect(await mergeInProgress(tree)).toEqual(["notes.md"]);
  await expect(updateBranch(tree, "main")).rejects.toThrow(
    "already in progress"
  );

  // Backing out returns the branch to exactly where it was.
  git(tree, "merge", "--abort");
  expect(await mergeInProgress(tree)).toBeNull();
  expect(git(tree, "rev-parse", "HEAD")).toBe(work);
  expect(git(tree, "status", "--porcelain")).toBe("");

  // Resolving and committing finishes the update, and then the branch merges.
  await updateBranch(tree, "main");
  writeFileSync(join(tree, "notes.md"), "two\nthree\n");
  git(tree, "add", "notes.md");
  expect(await mergeInProgress(tree)).toEqual([]);
  git(tree, "commit", "-q", "--no-edit");
  expect(await mergeInProgress(tree)).toBeNull();
  expect(await commitsBehind(tree, "main")).toBe(0);
  await mergeIntoBase(local, "ngb/clash-task", "main", "Merge clash-task");
  expect(readFileSync(join(local, "notes.md"), "utf8")).toBe("two\nthree\n");
});

test("taskSlug turns a task into a short branch-safe name", () => {
  expect(taskSlug("Fix the login redirect bug when SSO is on!")).toBe(
    "fix-the-login-redirect"
  );
  expect(taskSlug("   ")).toBe("task");
});

test("an approved pull request merges the repo's way, and its checks are read from gh", async () => {
  // A stand-in for the GitHub CLI: the repo allows squash and rebase (the viewer's default, merge, isn't
  // allowed), "pr merge" records how it was called, and "pr checks" answers from checks.txt.
  const bin = join(scratch, "bin-merge");
  mkdirSync(bin);
  const calls = join(bin, "calls.txt");
  const checks = join(bin, "checks.txt");
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"viewerDefaultMergeMethod":"MERGE","squashMergeAllowed":true,"mergeCommitAllowed":false,"rebaseMergeAllowed":true}' ;;
  "pr merge") echo "$@" >> "${calls}" ;;
  "pr checks") if [ -s "${checks}" ]; then cat "${checks}"; else echo "no checks reported on the 'x' branch" >&2; exit 1; fi ;;
esac
`
  );
  chmodSync(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const url = "https://github.com/acme/ship/pull/9";
    expect(await mergePullRequest(scratch, url)).toBe("squash");
    expect(readFileSync(calls, "utf8").trim()).toBe(`pr merge ${url} --squash`);

    // No checks at all passes, as on GitHub.
    writeFileSync(checks, "");
    expect(await pullRequestChecks(scratch, url)).toBe("pass");
    writeFileSync(checks, '[{"bucket":"pass"},{"bucket":"pending"}]');
    expect(await pullRequestChecks(scratch, url)).toBe("pending");
    writeFileSync(checks, '[{"bucket":"pass"},{"bucket":"fail"}]');
    expect(await pullRequestChecks(scratch, url)).toBe("fail");
    writeFileSync(checks, '[{"bucket":"pass"},{"bucket":"skipping"}]');
    expect(await pullRequestChecks(scratch, url)).toBe("pass");
  } finally {
    process.env.PATH = path;
  }
});
