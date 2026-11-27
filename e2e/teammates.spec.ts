import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

const ADD_PROJECT = /Add a project/u;
const INTRO = "Hi! What should I start on?";
const WATCHES_MAIN = /gh run list --branch main/u;
const WATCH_COMMANDS =
  /^gh run list --branch main .+\ngh pr list --state open .+$/u;
/** The template card, not the group picker's row for a hired bot whose name ends the same way. */
const CI_WATCHER = /^CI Watcher/u;
const PR_REVIEWER = /^PR Reviewer/u;

/** A one-commit repo whose origin points at GitHub, so GitHub teammates can join it. */
function githubRepo() {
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
  git("remote", "add", "origin", "https://github.com/example/demo.git");
  return repo;
}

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
  await expect(page.getByTestId("timeline").getByText(INTRO)).toBeVisible();
}

const row = (page: Page, name: string) =>
  page
    .locator("[data-conversation]")
    .filter({ has: page.getByText(name, { exact: true }) });

test("a developer teammate joins a repo with its routines set up, and leaves with it", async () => {
  const { app, page, gateway, close } = await launchApp();
  const repo = githubRepo();
  const name = `${basename(repo)} CI Watcher`;
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);

    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    const sheet = page.getByRole("dialog");
    await expect(
      sheet.getByText(`Teammates for ${basename(repo)}`)
    ).toBeVisible();
    await sheet.getByRole("button", { name: CI_WATCHER }).click();

    // It joins the repo's section in the sidebar, says hi, and already has its job.
    await expect(page.getByTestId("timeline").getByText(INTRO)).toBeVisible();
    await expect(row(page, name)).toBeVisible();
    await expect(
      page
        .locator("section")
        .filter({ hasText: basename(repo) })
        .first()
    ).toContainText(name);
    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByText("Watch CI")).toBeVisible();
    await expect(page.getByText("Every 10 minutes")).toBeVisible();
    await page.getByText("Watch CI").click();
    await expect(page.getByLabel("What to do")).toHaveValue(WATCHES_MAIN);
    // It wakes the model only for news, and checks on the light model.
    await expect(page.getByLabel("Watch for news")).toHaveValue(WATCH_COMMANDS);
    await expect(page.getByLabel("Model")).toHaveValue("light");
    if (process.env.NGB_SCREENSHOTS) {
      await page.screenshot({
        path: join(process.env.NGB_SCREENSHOTS, "ci-watcher-routine.png"),
      });
    }
    await page.getByRole("button", { name: "Back" }).click();
    await page.getByRole("button", { name: "Instructions" }).click();
    await expect(
      page.getByPlaceholder(`What should ${name} do, and how?`)
    ).toHaveValue(
      new RegExp(`hand it to ${basename(repo)} Chief with message_bot`, "u")
    );

    // A project has one of each, so it isn't offered twice.
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await expect(
      sheet.getByRole("button", { name: PR_REVIEWER })
    ).toBeVisible();
    await expect(sheet.getByRole("button", { name: CI_WATCHER })).toHaveCount(
      0
    );
    await page.keyboard.press("Escape");

    // Removing the project takes its teammates (and their routines) with it.
    await page
      .locator("section button")
      .filter({ hasText: basename(repo) })
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Remove project" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Remove" })
      .click();
    await expect(row(page, name)).toHaveCount(0);
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});
