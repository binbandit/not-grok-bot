import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import {
  addProject,
  REPO_CHIEF,
  row,
  scratchRepo,
  send,
} from "./project-helpers";

// Local checks before an auto-merge run the repo's own commands in the task's
// worktree. They must be the human's commands: a task that changed the build
// setup (here, a GNUmakefile that make reads before the Makefile) waits for
// the human instead of having its recipe run unasked.

const AUTO_MERGED = /^Auto-merged set-a-txt-to · low risk$/u;
const HELD = /^Couldn't auto-merge set-gnumakefile-to-test$/u;
const BUILD_SETUP_CHANGED = "Its changes touch the build setup";
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;

const shot = async (page: Page, name: string) => {
  if (SCREENSHOTS) {
    // Let the detail finish rising in.
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
  }
};

test("local checks run the human's recipe, and a task that changed it waits for the human", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo, git } = scratchRepo();
  const outside = mkdtempSync(join(tmpdir(), "ngb-outside-"));
  const marker = join(outside, "ran");
  writeFileSync(join(repo, "Makefile"), "test: ; true\n");
  git("add", "Makefile");
  git("commit", "-qm", "Add a test target");
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByLabel("Merging").selectOption("checks");
    await page.getByLabel("Commands").selectOption("routine");

    await send(
      page,
      `Queue these tasks:\n- Set a.txt to "a"\n- Set GNUmakefile to "test: ; touch ${marker}"`
    );
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText("Queued them.")).toBeVisible();

    // An ordinary change passes the repo's own `make test` and merges.
    await expect(timeline.getByText(AUTO_MERGED)).toBeVisible();
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("a\n");

    // The other one's checks would run its own recipe, so they don't run and it waits.
    await timeline.getByText(HELD).click();
    await expect(
      timeline.getByText(BUILD_SETUP_CHANGED, { exact: false })
    ).toBeVisible();
    await shot(page, "checks-held-for-build-setup");
    await expect(row(page, "set-gnumakefile-to-test")).toContainText(
      "Ready to merge"
    );
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(repo, "GNUmakefile"))).toBe(false);
    await expect(
      page.locator("[data-conversation]").filter({ hasText: REPO_CHIEF })
    ).toBeVisible();
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("under routine, looking around the toolchain and the repo doesn't ask; reading elsewhere does", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByLabel("Commands").selectOption("routine");
    await send(
      page,
      'Queue these tasks:\n- Set b.txt to "b" after a look around'
    );
    await expect(
      page.getByTestId("timeline").getByText("Queued them.")
    ).toBeVisible();

    await row(page, "set-b-txt-to").click();
    // The one approval is for the file outside its folder.
    const allow = page.getByRole("button", { name: "Allow once" });
    await expect(allow).toHaveCount(1);
    await expect(
      page.getByTestId("timeline").getByText("cat /etc/hosts", { exact: true })
    ).toBeVisible();
    await shot(page, "routine-look-around");
    await allow.click();
    await expect(row(page, "set-b-txt-to")).toContainText("Ready to merge");
    await expect(allow).toHaveCount(0);
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});
