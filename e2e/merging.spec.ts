import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import {
  addProject,
  githubRepo,
  REPO_CHIEF,
  row,
  send,
  sweep,
} from "./project-helpers";

// Merging pull requests under the human's policy, against a fake GitHub
// (e2e/fake-gh): an approval covers exactly the commit the chief reviewed,
// checks are read for that commit, the policy is decided again right before
// a merge, and nothing the task bot did after its merge is thrown away.

type Repo = ReturnType<typeof githubRepo>;

const PR_URL = "https://github.com/acme/demo/pull/1";
const CHANGED =
  "add-greeting changed after it was approved, so it wasn't merged";

const merges = (repo: Repo) =>
  repo.github
    .read()
    .calls.filter(([group, action]) => group === "pr" && action === "merge");

/** The task bot's worktree, wherever the app put it. */
function worktreeOf(repo: Repo, name: string) {
  const path = repo
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .find((line) => line.startsWith("worktree ") && line.endsWith(`/${name}`))
    ?.slice("worktree ".length);
  if (!path) {
    throw new Error(`No worktree for ${name}`);
  }
  return path;
}

/** Commits a file in a worktree as its task bot would, optionally pushing it. */
function commitIn(worktree: string, file: string, text: string, push: boolean) {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Bot", "-c", "user.email=bot@example.com", ...args],
      { cwd: worktree, encoding: "utf8" }
    ).trim();
  writeFileSync(join(worktree, file), text);
  git("add", file);
  git("commit", "-qm", `Edit ${file}`);
  if (push) {
    git("push", "-q", "origin", "HEAD");
  }
  return git("rev-parse", "HEAD");
}

/** Adds the repo, sets how it merges, and has the chief spawn add-greeting, which opens a pull request and reports. */
async function openedPullRequest(
  page: Page,
  repo: Repo,
  app: Parameters<typeof addProject>[1],
  merging: "human" | "checks"
) {
  await addProject(page, app, repo.repo);
  await page.getByRole("button", { name: "Details" }).click();
  await page.getByLabel("Merging").selectOption(merging);
  // git add, commit and push run without asking, and so does opening the pull request.
  await page.getByLabel("Commands").selectOption("routine");
  await send(page, "Spawn a task bot for a pull request");
  await expect(
    page.getByTestId("timeline").getByText("Spawned add-greeting.")
  ).toBeVisible();
  await expect.poll(() => repo.github.read().prs.length).toBe(1);
}

test("approved work waits for its commit's checks, then merges once GitHub has worked out that it can", async () => {
  const repo = githubRepo();
  const { app, page, gateway, close } = await launchApp(repo.launch);
  try {
    await onboard(page, gateway.url);
    repo.github.change((github) => {
      github.checks.default = "PENDING";
    });
    await openedPullRequest(page, repo, app, "checks");
    // The chief reviewed and approved it while CI was still running.
    await expect(row(page, "add-greeting")).toContainText("Checks running");

    // CI passes, but GitHub hasn't worked out yet whether it can merge (it does that lazily).
    repo.github.change((github) => {
      github.checks.default = "SUCCESS";
      const [pr] = github.prs;
      if (pr) {
        pr.unknownFor = 1;
      }
    });
    await sweep(page);
    await expect.poll(() => merges(repo).length).toBe(1);
    // That's no answer, so it stays set to merge instead of waiting for the human.
    await expect.poll(() => repo.github.read().prs[0]?.unknownFor).toBe(0);
    await expect(row(page, "add-greeting")).toContainText("Merging");

    // A few model turns and gh calls: room for a slow machine.
    await expect
      .poll(
        async () => {
          await sweep(page);
          return repo.github.read().prs[0]?.state;
        },
        { timeout: 20_000 }
      )
      .toBe("MERGED");
    await expect(row(page, "add-greeting")).toHaveCount(0);
    expect(repo.github.onMain("greeting.txt")).toBe("hi\n");
    // Each merge was only allowed at the commit the chief approved.
    const approved = repo.github.read().prs[0]?.mergedHead ?? "";
    for (const call of merges(repo)) {
      expect(call).toEqual([
        "pr",
        "merge",
        PR_URL,
        "--squash",
        "--match-head-commit",
        approved,
      ]);
    }
  } finally {
    await close();
    rmSync(repo.repo, { recursive: true, force: true });
    rmSync(repo.origin, { recursive: true, force: true });
  }
});

test("a push after the chief's approval isn't merged until the chief has reviewed it", async () => {
  const repo = githubRepo();
  const { app, page, gateway, close } = await launchApp(repo.launch);
  try {
    await onboard(page, gateway.url);
    repo.github.change((github) => {
      github.checks.default = "PENDING";
    });
    await openedPullRequest(page, repo, app, "checks");
    await expect(row(page, "add-greeting")).toContainText("Checks running");
    const approved = repo.github.read().calls.length;

    // Something else lands on the pull request, and its checks (like the approved commit's) pass.
    const pushed = commitIn(
      worktreeOf(repo, "add-greeting"),
      "greeting.txt",
      "hi there\n",
      true
    );
    repo.github.change((github) => {
      github.checks.default = "SUCCESS";
    });
    await sweep(page);

    // It isn't merged on the old approval: the chief hears, reviews what's there now, and approves that.
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText(CHANGED)).toBeVisible({ timeout: 20_000 });
    // A few model turns and gh calls: room for a slow machine.
    await expect
      .poll(
        async () => {
          await sweep(page);
          return repo.github.read().prs[0]?.state;
        },
        { timeout: 20_000 }
      )
      .toBe("MERGED");
    expect(repo.github.onMain("greeting.txt")).toBe("hi there\n");
    const after = repo.github.read().calls.slice(approved);
    expect(
      after.filter(([group, action]) => group === "pr" && action === "merge")
    ).toEqual([
      ["pr", "merge", PR_URL, "--squash", "--match-head-commit", pushed],
    ]);
    await expect(row(page, "add-greeting")).toHaveCount(0);
  } finally {
    await close();
    rmSync(repo.repo, { recursive: true, force: true });
    rmSync(repo.origin, { recursive: true, force: true });
  }
});

test("switching to merging each one yourself stops an auto-merge that's waiting on checks", async () => {
  const repo = githubRepo();
  const { app, page, gateway, close } = await launchApp(repo.launch);
  try {
    await onboard(page, gateway.url);
    repo.github.change((github) => {
      github.checks.default = "PENDING";
    });
    await openedPullRequest(page, repo, app, "checks");
    await expect(row(page, "add-greeting")).toContainText("Checks running");

    // The chief's details are still open from setting the policy.
    await page.getByLabel("Merging").selectOption("human");
    await expect(
      page
        .getByTestId("timeline")
        .getByText("add-greeting won't auto-merge after all")
    ).toBeVisible();
    await expect(row(page, "add-greeting")).toContainText("PR open");

    // CI passes afterwards, and the regular sweep comes round: it waits for the human all the same.
    repo.github.change((github) => {
      github.checks.default = "SUCCESS";
    });
    await sweep(page);
    await sweep(page);
    await page.waitForTimeout(1000);
    expect(merges(repo)).toEqual([]);
    expect(repo.github.read().prs[0]?.state).toBe("OPEN");
    await expect(row(page, "add-greeting")).toContainText("PR open");
  } finally {
    await close();
    rmSync(repo.repo, { recursive: true, force: true });
    rmSync(repo.origin, { recursive: true, force: true });
  }
});

test("a merged pull request doesn't retire a task bot with commits that weren't in it", async () => {
  const repo = githubRepo();
  const { app, page, gateway, close } = await launchApp(repo.launch);
  try {
    await onboard(page, gateway.url);
    await openedPullRequest(page, repo, app, "human");
    await expect(row(page, "add-greeting")).toContainText("PR open");
    await expect(
      page.getByTestId("timeline").getByText("add-greeting is ready to merge.")
    ).toBeVisible();

    // The bot commits more without pushing, and then the human squash-merges the pull request on GitHub.
    const worktree = worktreeOf(repo, "add-greeting");
    const later = commitIn(worktree, "later.txt", "not in the PR\n", false);
    execFileSync(
      join(import.meta.dirname, "fake-gh", "gh"),
      ["pr", "merge", PR_URL, "--squash"],
      { env: { ...process.env, ...repo.launch.env } }
    );
    await sweep(page);

    // It stays, blocked, with its branch and that commit, and the chief is told why.
    await expect(row(page, "add-greeting")).toContainText("Blocked");
    await page
      .locator("[data-conversation]")
      .filter({ hasText: REPO_CHIEF })
      .click();
    await expect(
      page
        .getByTestId("timeline")
        .getByText("add-greeting merged without all of its work")
    ).toBeVisible();
    expect(repo.git("rev-parse", "ngb/add-greeting").trim()).toBe(later);
    expect(repo.github.onMain("greeting.txt")).toBe("hi\n");

    // Sweeping again leaves it be.
    await sweep(page);
    await expect(row(page, "add-greeting")).toContainText("Blocked");
  } finally {
    await close();
    rmSync(repo.repo, { recursive: true, force: true });
    rmSync(repo.origin, { recursive: true, force: true });
  }
});
