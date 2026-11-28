import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import {
  addProject,
  REPO_CHIEF,
  row,
  scratchRepo,
  send,
  sweep,
} from "./project-helpers";

// Where a task stands: blocked stays blocked until someone decides, the
// queue keeps every task until its bot is really there (through crashes and
// git failures), and "task bots at once" holds even when work is sent back.

const MESSAGED_CHIEF = /^Messaged ngb-repo-\w+ Chief$/u;
const COULDNT_START = /^Couldn't start "Set a\.txt to "a"" yet$/u;

test("a task that reports blocked stays blocked when its turn ends", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByLabel("Commands").selectOption("allow");
    await send(page, "Spawn a task bot that gets blocked");
    await expect(
      page.getByTestId("timeline").getByText("Spawned half-done.")
    ).toBeVisible();

    // It commits what it has and reports blocked, which ends its turn.
    await row(page, "half-done").click();
    await expect(
      page.getByTestId("timeline").getByRole("button", { name: MESSAGED_CHIEF })
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await expect(row(page, "half-done")).toContainText("Blocked");
    await expect(page.getByTestId("task-stage")).toHaveText("Blocked");
    await expect(
      page.getByText("Half done: should the notes be public?").first()
    ).toBeVisible();
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a queued task git can't set up stays queued, with why", async () => {
  const { app, page, gateway, dataDir, close } = await launchApp();
  const { repo } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    // Task worktrees go under Worktrees/, and a file in its place makes git fail.
    writeFileSync(join(dataDir, "Worktrees"), "in the way\n");
    await send(page, 'Queue these tasks:\n- Set a.txt to "a"');
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText("Queued them.")).toBeVisible();
    await expect(timeline.getByText(COULDNT_START)).toBeVisible();

    const queued = page.locator("[data-queued]");
    await expect(queued).toHaveCount(1);
    await expect(queued).toContainText("Couldn't start");
    // The regular sweep keeps it, and doesn't say so again.
    await sweep(page);
    await expect(queued).toHaveCount(1);
    await expect(timeline.getByText(COULDNT_START)).toHaveCount(1);
    await expect(row(page, "set-a-txt-to")).toHaveCount(0);
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a queued task the app was setting up when it crashed starts after the restart", async () => {
  // An origin that never answers keeps the new task's worktree setup (it fetches first) going.
  const connected = Promise.withResolvers<void>();
  const silent = createServer(() => connected.resolve());
  await new Promise<void>((ready) => silent.listen(0, "127.0.0.1", ready));
  const { port } = silent.address() as { port: number };
  const { repo, git } = scratchRepo();
  git("remote", "add", "origin", `http://127.0.0.1:${port}/repo.git`);
  const { app, page, gateway, restart, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await send(page, 'Queue these tasks:\n- Set a.txt to "a" slowly');
    await connected.promise;

    // The app dies right then. When it's back (and origin is gone), the task is still there and starts.
    silent.close();
    const { page: reopened } = await restart({ crash: true });
    await expect(reopened.locator("[data-queued]")).toHaveCount(1);
    await sweep(reopened);
    await expect(row(reopened, "set-a-txt-to")).toContainText("Working");
    await expect(reopened.locator("[data-queued]")).toHaveCount(0);
    expect(
      execFileSync(
        "git",
        ["branch", "--list", "--format=%(refname:short)", "ngb/*"],
        {
          cwd: repo,
          encoding: "utf8",
        }
      ).trim()
    ).toBe("ngb/set-a-txt-to");
  } finally {
    silent.close();
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("work sent back while every slot is taken waits for one, so the limit holds", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByLabel("Task bots at once").selectOption("1");
    await page.getByLabel("Commands").selectOption("allow");
    await send(
      page,
      'Queue these tasks:\n- Set a.txt to "a"\n- Set b.txt to "b" slowly'
    );
    const timeline = page.getByTestId("timeline");
    // a finishes and the chief approves it; b takes the one slot.
    await expect(
      timeline.getByText("set-a-txt-to is ready to merge.")
    ).toBeVisible();
    await expect(row(page, "set-a-txt-to")).toContainText("Ready to merge");
    await expect(row(page, "set-b-txt-to")).toContainText("Working");

    // The chief sends a back for changes. With b working, it waits its turn instead of making two.
    await send(page, "Send set-a-txt-to back for a README line");
    await expect(timeline.getByText("Sent it back.")).toBeVisible();
    await expect(row(page, "set-a-txt-to")).toContainText("Queued");
    await expect(row(page, "set-b-txt-to")).toContainText("Working");
    await expect(
      page
        .locator("[data-conversation]")
        .filter({ hasText: REPO_CHIEF })
        .first()
    ).toBeVisible();

    // A slot frees up (the limit goes up), and a goes back to work ahead of anything new.
    await page.getByLabel("Task bots at once").selectOption("2");
    await expect(row(page, "set-a-txt-to")).toContainText("Ready to merge");
    await expect(row(page, "set-b-txt-to")).toContainText("Working");
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});
