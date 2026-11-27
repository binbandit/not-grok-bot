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
  branchTip,
  changesSince,
  commitsBehind,
  createWorktree,
  forkPoint,
  hasNewCommits,
  inspectRepo,
  isAncestor,
  isMergedLocally,
  isolatedCheckout,
  MergeConflictError,
  mergeInProgress,
  mergeIntoBase,
  mergePullRequest,
  openPullRequest,
  pullRequestChecks,
  pullRequestState,
  removeCheckout,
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
    `#!/bin/sh\nif [ "$2" = "create" ]; then echo "https://github.com/acme/ship/pull/7"; else printf '{"state":"%s","headRefOid":"c0ffee"}' "$(cat "${join(bin, "state.txt")}")"; fi\n`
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
  ).toEqual({ state: "OPEN", head: "c0ffee" });
  writeFileSync(join(bin, "state.txt"), "MERGED");
  expect(
    await pullRequestState(shipTree, "https://github.com/acme/ship/pull/7")
  ).toEqual({ state: "MERGED", head: "c0ffee" });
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

test("an approved pull request merges the repo's way, only at the approved commit, with checks read for that commit", async () => {
  // A stand-in for the GitHub CLI: the repo allows squash and rebase (the viewer's default, merge, isn't
  // allowed), "pr merge" records how it was called, and "api graphql" answers from rollup.txt for the
  // pull request whose head is in head.txt.
  const bin = join(scratch, "bin-merge");
  mkdirSync(bin);
  const calls = join(bin, "calls.txt");
  const rollup = join(bin, "rollup.txt");
  const head = join(bin, "head.txt");
  const committed = join(bin, "committed.txt");
  writeFileSync(committed, "2020-01-01T00:00:00Z");
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"viewerDefaultMergeMethod":"MERGE","squashMergeAllowed":true,"mergeCommitAllowed":false,"rebaseMergeAllowed":true}' ;;
  "pr merge") echo "$@" >> "${calls}" ;;
  "api graphql") echo "$@" >> "${calls}"; printf '{"data":{"repository":{"pullRequest":{"headRefOid":"%s"},"object":{"committedDate":"%s","statusCheckRollup":%s}}}}' "$(cat "${head}")" "$(cat "${committed}")" "$(cat "${rollup}")" ;;
esac
`
  );
  chmodSync(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const url = "https://github.com/acme/ship/pull/9";
    expect(await mergePullRequest(scratch, url, "a1b2")).toBe("squash");
    expect(readFileSync(calls, "utf8").trim()).toBe(
      `pr merge ${url} --squash --match-head-commit a1b2`
    );

    writeFileSync(head, "a1b2");
    // No checks at all passes, as on GitHub.
    writeFileSync(rollup, "null");
    expect(await pullRequestChecks(scratch, url, "a1b2")).toEqual({
      head: "a1b2",
      checks: "pass",
    });
    // Just pushed, with nothing reported yet: its CI may not have started, so that's not a pass.
    writeFileSync(committed, new Date().toISOString());
    expect(await pullRequestChecks(scratch, url, "a1b2")).toEqual({
      head: "a1b2",
      checks: "pending",
    });
    writeFileSync(committed, "2020-01-01T00:00:00Z");
    // Committed long ago but pushed (and approved) just now: the grace counts from the approval.
    expect(await pullRequestChecks(scratch, url, "a1b2", Date.now())).toEqual({
      head: "a1b2",
      checks: "pending",
    });
    expect(
      await pullRequestChecks(scratch, url, "a1b2", Date.now() - 10 * 60_000)
    ).toEqual({ head: "a1b2", checks: "pass" });
    // The checks asked about are the approved commit's, whatever the head is now.
    const asked = readFileSync(calls, "utf8").trim().split("\n").at(-1);
    expect(asked).toContain("owner=acme");
    expect(asked).toContain("name=ship");
    expect(asked).toContain("number=9");
    expect(asked).toContain("sha=a1b2");
    for (const [state, checks] of [
      ["PENDING", "pending"],
      ["EXPECTED", "pending"],
      ["FAILURE", "fail"],
      ["ERROR", "fail"],
      ["SUCCESS", "pass"],
    ] as const) {
      writeFileSync(rollup, `{"state":"${state}"}`);
      // biome-ignore lint/performance/noAwaitInLoops: one fake gh answer at a time.
      expect(await pullRequestChecks(scratch, url, "a1b2")).toEqual({
        head: "a1b2",
        checks,
      });
    }
    // A push since: the head says so, so passing checks can't be mistaken for the new commit's.
    writeFileSync(head, "c3d4");
    expect(await pullRequestChecks(scratch, url, "a1b2")).toEqual({
      head: "c3d4",
      checks: "pass",
    });
    // Not a pull request gh can read: nothing to go on.
    expect(
      await pullRequestChecks(scratch, "https://example.com/x", "a1b2")
    ).toBeNull();
  } finally {
    process.env.PATH = path;
  }
});

test("checks run on an isolated checkout of exactly the approved commit, with the worktree's dependencies", async () => {
  const local = initRepo("isolated", "app.js", "v1\n");
  writeFileSync(join(local, ".gitignore"), "node_modules/\n");
  git(local, "add", ".gitignore");
  git(local, "commit", "-qm", "ignore deps");
  const tree = join(scratch, "worktrees", "isolated-task");
  await createWorktree(local, "ngb/isolated-task", "main", tree);
  commitFile(tree, "app.js", "approved\n");
  const approved = await branchTip(tree, "ngb/isolated-task");
  expect(approved).toBe(git(tree, "rev-parse", "HEAD"));
  // Since the approval: an uncommitted edit, a new file and an installed dependency.
  writeFileSync(join(tree, "app.js"), "edited after\n");
  writeFileSync(join(tree, "extra.js"), "untracked\n");
  mkdirSync(join(tree, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(tree, "node_modules", "dep", "index.js"), "dep\n");

  const checkout = `${tree}.checks`;
  await isolatedCheckout(local, tree, approved ?? "", checkout);
  expect(readFileSync(join(checkout, "app.js"), "utf8")).toBe("approved\n");
  expect(existsSync(join(checkout, "extra.js"))).toBe(false);
  expect(
    readFileSync(join(checkout, "node_modules", "dep", "index.js"), "utf8")
  ).toBe("dep\n");
  // A copy: what the checks write there stays there.
  writeFileSync(join(checkout, "node_modules", "dep", "index.js"), "changed\n");
  expect(
    readFileSync(join(tree, "node_modules", "dep", "index.js"), "utf8")
  ).toBe("dep\n");

  // Another run starts clean, even over a leftover from one that was cut off.
  await isolatedCheckout(local, tree, approved ?? "", checkout);
  expect(
    readFileSync(join(checkout, "node_modules", "dep", "index.js"), "utf8")
  ).toBe("dep\n");
  await removeCheckout(local, checkout);
  expect(existsSync(checkout)).toBe(false);
  expect(git(local, "worktree", "list")).not.toContain(".checks");
});

test("a local merge takes exactly the approved commit, and a review reads exactly one", async () => {
  const local = initRepo("exact", "notes.md", "one\n");
  const tree = join(scratch, "worktrees", "exact-task");
  await createWorktree(local, "ngb/exact-task", "main", tree);
  commitFile(tree, "notes.md", "approved\n");
  const approved = git(tree, "rev-parse", "HEAD");
  // The branch moves on after the approval, and there's an uncommitted edit too.
  commitFile(tree, "later.md", "not reviewed\n");
  writeFileSync(join(tree, "notes.md"), "uncommitted\n");

  const review = await changesSince(tree, "main", approved);
  expect(review.files.map((file) => file.path)).toEqual(["notes.md"]);
  expect(review.patch).toContain("+approved");
  expect(review.patch).not.toContain("uncommitted");
  expect(review.commits).toHaveLength(1);

  await mergeIntoBase(local, approved, "main", "Merge exact-task");
  expect(readFileSync(join(local, "notes.md"), "utf8")).toBe("approved\n");
  expect(existsSync(join(local, "later.md"))).toBe(false);
  // What was merged is on main; the commit after it isn't.
  expect(await isAncestor(local, approved, "main")).toBe(true);
  const tip = await branchTip(local, "ngb/exact-task");
  expect(await isAncestor(local, tip ?? "", "main")).toBe(false);
  expect(await isAncestor(local, "not-a-commit", "main")).toBe(false);
  expect(await branchTip(local, "ngb/no-such-branch")).toBeNull();
});

test("the base can't be stood in for by a ref a task makes, like a branch named origin/main or a tag named main", async () => {
  const origin = join(scratch, "shadow-origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const local = initRepo("shadow", "notes.md", "one\n");
  git(local, "remote", "add", "origin", origin);
  git(local, "push", "-q", "origin", "main");
  git(local, "fetch", "-q", "origin");
  const base = git(local, "rev-parse", "refs/heads/main");

  // A task's own commit, then refs named so that short names would find them first.
  const tree = join(scratch, "worktrees", "shadow-task");
  await createWorktree(local, "ngb/shadow-task", "main", tree);
  commitFile(tree, "task.md", "task\n");
  const task = git(tree, "rev-parse", "HEAD");
  git(local, "branch", "origin/main", task);
  git(local, "tag", "main", task);
  git(local, "tag", "ngb/shadow-task", base);

  // The task's work still counts as its own and unmerged, and nothing moved under it.
  expect(await hasNewCommits(tree, "main")).toBe(true);
  expect(await forkPoint(tree, "main")).toBe(base);
  expect(await commitsBehind(tree, "main")).toBe(0);
  expect(await updateBranch(tree, "main")).toEqual({ kind: "current" });
  expect(await isMergedLocally(local, "ngb/shadow-task", "main", true)).toBe(
    false
  );
  // A new task starts from the real base.
  const next = join(scratch, "worktrees", "shadow-next");
  expect(await createWorktree(local, "ngb/shadow-next", "main", next)).toBe(
    base
  );
});
