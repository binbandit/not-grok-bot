import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorktree,
  hasNewCommits,
  inspectRepo,
  isMergedLocally,
  mergeIntoBase,
  openPullRequest,
  pullRequestState,
  removeWorktree,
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

test("taskSlug turns a task into a short branch-safe name", () => {
  expect(taskSlug("Fix the login redirect bug when SSO is on!")).toBe(
    "fix-the-login-redirect"
  );
  expect(taskSlug("   ")).toBe("task");
});
