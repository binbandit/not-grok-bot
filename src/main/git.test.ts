import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorktree,
  inspectRepo,
  isMergedLocally,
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

  const start = await createWorktree(
    repo,
    "ngb/add-greeting",
    "main",
    worktree
  );
  expect(await isMergedLocally(repo, "ngb/add-greeting", "main", start)).toBe(
    false
  );

  writeFileSync(join(worktree, "greeting.txt"), "hi\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", "add greeting");
  expect(await isMergedLocally(repo, "ngb/add-greeting", "main", start)).toBe(
    false
  );

  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "ngb/add-greeting");
  expect(await isMergedLocally(repo, "ngb/add-greeting", "main", start)).toBe(
    true
  );

  await removeWorktree(repo, worktree, "ngb/add-greeting");
  expect(existsSync(worktree)).toBe(false);
  expect(git(repo, "branch", "--list", "ngb/add-greeting")).toBe("");
});

test("taskSlug turns a task into a short branch-safe name", () => {
  expect(taskSlug("Fix the login redirect bug when SSO is on!")).toBe(
    "fix-the-login-redirect"
  );
  expect(taskSlug("   ")).toBe("task");
});
