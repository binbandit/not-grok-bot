import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

const ADD_PROJECT = /Add a project/u;
const ALLOW_PROJECT = /Allow all commands in/u;
const REPO_CHIEF = /ngb-repo-\w+ Chief/u;
const ASK_REPO_CHIEF = /^Ask ngb-repo-\w+ Chief$/u;
const MERGE_APPROVAL = /Allow ngb-repo-\w+ Chief to merge add-greeting\?/u;

/** A one-commit repo with no remote, like a fresh local project. */
function scratchRepo() {
  const repo = mkdtempSync(join(tmpdir(), "ngb-repo-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo, encoding: "utf8" }
    );
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "demo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { repo, git };
}

/** Adds a scratch repo as a project; its chief's chat opens with a hello. */
async function addProject(page: Page, app: ElectronApplication, repo: string) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [path] });
  }, repo);
  await page.getByRole("button", { name: "New chat (⌘N)" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: ADD_PROJECT })
    .click();
  const timeline = page.getByTestId("timeline");
  // The repo's chief opens (not the Chief of Staff from onboarding) and says hi.
  await expect(page.getByTestId("composer")).toHaveAttribute(
    "placeholder",
    ASK_REPO_CHIEF
  );
  await expect(timeline.getByText("Hi! What should I start on?")).toBeVisible();
}

/** Adds a scratch repo as a project and has its chief spawn add-greeting, which commits and reports back. */
async function readyTask(page: Page, app: ElectronApplication, repo: string) {
  await addProject(page, app, repo);
  const timeline = page.getByTestId("timeline");
  await page
    .getByTestId("composer")
    .fill("Spawn a task bot to add a greeting file");
  await page.getByTestId("composer").press("Enter");
  await expect(timeline.getByText("Spawned add-greeting.")).toBeVisible();

  // The task bot asks before its first command; allow everything in this project.
  await row(page, "add-greeting").click();
  await page.getByRole("button", { name: ALLOW_PROJECT }).click();
  await expect(row(page, "add-greeting")).toContainText("Ready to merge");

  // The chief heard back.
  await page
    .locator("[data-conversation]")
    .filter({ hasText: REPO_CHIEF })
    .click();
  await expect(
    timeline.getByText("add-greeting is ready to merge.")
  ).toBeVisible();
}

/** Presses Merge into main in the open task bot's details and confirms. */
async function mergeFromDetails(page: Page) {
  await page.getByRole("button", { name: "Merge into main" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Merge" })
    .click();
}

/** A sidebar row by the bot's exact name (previews can mention other bots). */
const row = (page: Page, name: string) =>
  page
    .locator("[data-conversation]")
    .filter({ has: page.getByText(name, { exact: true }) });

/** The task is merged into main and every trace of the task bot is gone. */
function expectMergedAndRetired(
  repo: string,
  git: (...args: string[]) => string
) {
  expect(readFileSync(join(repo, "greeting.txt"), "utf8")).toBe("hi\n");
  expect(git("branch", "--list", "ngb/add-greeting").trim()).toBe("");
  expect(existsSync(join(repo, ".git", "worktrees", "add-greeting"))).toBe(
    false
  );
}

test("a task bot merged from its details retires and hands back to its chief", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo, git } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await readyTask(page, app, repo);

    await row(page, "add-greeting").click();
    await page.getByRole("button", { name: "Details" }).click();
    await mergeFromDetails(page);
    await expect(row(page, "add-greeting")).toHaveCount(0);
    // The retired bot's chat closed; its chief's chat, with the news, opened instead.
    await expect(page.getByTestId("composer")).toHaveAttribute(
      "placeholder",
      ASK_REPO_CHIEF
    );
    await expect(
      page
        .getByTestId("timeline")
        .getByText("add-greeting was merged and retired")
    ).toBeVisible();
    // Its report stays signed: the Spawned and Message from lines, and the bubble's label.
    await expect(
      page.getByTestId("timeline").getByText("add-greeting", { exact: true })
    ).toHaveCount(3);
    expectMergedAndRetired(repo, git);
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a chief merges a task bot when asked, once the human approves", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo, git } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await readyTask(page, app, repo);

    await page.getByTestId("composer").fill("Merge add-greeting");
    await page.getByTestId("composer").press("Enter");
    await expect(page.getByText(MERGE_APPROVAL)).toBeVisible();
    await page.getByRole("button", { name: "Allow once" }).click();
    await expect(
      page.getByTestId("timeline").getByText("Merged add-greeting.")
    ).toBeVisible();
    await expect(row(page, "add-greeting")).toHaveCount(0);
    expectMergedAndRetired(repo, git);
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a task bot whose branch conflicts after another merges is asked to update it, then merges", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo, git } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    // Both task bots run their commands without stopping to ask.
    await page.getByRole("button", { name: "Details" }).click();
    await page
      .getByRole("switch", { name: "Run commands without asking" })
      .click();

    // Two tasks change README.md's only line, each on its own branch from main.
    await page
      .getByTestId("composer")
      .fill("Spawn two task bots to change the README");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Spawned both.")
    ).toBeVisible();
    await expect(row(page, "say-hello")).toContainText("Ready to merge");
    await expect(row(page, "say-howdy")).toContainText("Ready to merge");

    await row(page, "say-hello").click();
    await mergeFromDetails(page);
    await expect(row(page, "say-hello")).toHaveCount(0);

    // main moved on by say-hello's commit and its merge commit.
    await row(page, "say-howdy").click();
    await expect(page.getByText("Behind main by 2 commits")).toBeVisible();
    await mergeFromDetails(page);
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "say-howdy's branch conflicts with main in README.md, so nothing was merged."
    );
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("Hello\n");
    expect(git("status", "--porcelain").trim()).toBe("");

    await dialog
      .getByRole("button", { name: "Ask say-howdy to update its branch" })
      .click();
    const timeline = page.getByTestId("timeline");
    await expect(
      timeline.getByText("Asked say-howdy to update its branch with main")
    ).toBeVisible();
    await expect(
      timeline.getByText("Updating its branch with main hit conflicts")
    ).toBeVisible();
    // Once it has resolved, committed and reported, it's level with main and ready again.
    await expect(page.getByText("Behind main by")).toHaveCount(0);
    await expect(row(page, "say-howdy")).toContainText("Ready to merge");

    await mergeFromDetails(page);
    await expect(row(page, "say-howdy")).toHaveCount(0);
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe(
      "Hello\nHowdy\n"
    );
    expect(git("branch", "--list", "ngb/*").trim()).toBe("");
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});
