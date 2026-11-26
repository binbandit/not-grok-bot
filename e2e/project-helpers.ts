import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect } from "@playwright/test";

// Repos and chiefs for the project specs.

const ADD_PROJECT = /Add a project/u;
export const ASK_REPO_CHIEF = /^Ask ngb-repo-\w+ Chief$/u;
export const REPO_CHIEF = /ngb-repo-\w+ Chief/u;

/** A one-commit repo with no remote, like a fresh local project. */
export function scratchRepo() {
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

/** Adds a scratch repo as a project; its chief studies it, then its chat opens with a hello. */
export async function addProject(
  page: Page,
  app: ElectronApplication,
  repo: string
) {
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

/** A sidebar row by the bot's exact name (previews can mention other bots). */
export const row = (page: Page, name: string) =>
  page
    .locator("[data-conversation]")
    .filter({ has: page.getByText(name, { exact: true }) });

/** Sends the open chat a message. */
export async function send(page: Page, text: string) {
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("composer").press("Enter");
}
