import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

const TITLE = /^# Chat with /u;
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
const shot = async (page: import("@playwright/test").Page, name: string) => {
  if (SCREENSHOTS) {
    // Let sheets and menus finish animating in.
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
  }
};

test("export a chat as Markdown from the sidebar and the details panel", async () => {
  const { app, page, gateway, close, dataDir } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByTestId("composer").fill("Pick a drink for me");
    await page.getByTestId("composer").press("Enter");
    const timeline = page.getByTestId("timeline");
    await timeline.getByRole("button", { name: "Coffee" }).click();
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();

    // The save dialog is native; answer it with a path in the test's profile.
    const target = join(dataDir, "export.md");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () =>
        Promise.resolve({ canceled: false, filePath });
    }, target);

    await page
      .locator("[data-conversation]")
      .first()
      .click({ button: "right" });
    await shot(page, "export-menu");
    await page.getByRole("menuitem", { name: "Export chat…" }).click();
    await expect.poll(() => existsSync(target)).toBe(true);
    const markdown = readFileSync(target, "utf8");
    expect(markdown).toMatch(TITLE);
    expect(markdown).toContain("**Sam** · ");
    expect(markdown).toContain("Pick a drink for me");
    expect(markdown).toContain("Hi! What should I start on?");
    expect(markdown).toContain("Which one?\n\n- [ ] A: Tea\n- [x] B: Coffee");
    expect(markdown).toContain("Coffee it is.");

    writeFileSync(target, "");
    await page.getByRole("button", { name: "Details" }).click();
    const exportRow = page.getByTestId("details").getByText("Export chat…");
    await exportRow.scrollIntoViewIfNeeded();
    await shot(page, "export-details");
    await exportRow.click();
    await expect
      .poll(() => readFileSync(target, "utf8"))
      .toContain("Coffee it is.");
  } finally {
    await close();
  }
});

test("delete all data stops the bots, wipes the profile and lands on onboarding", async () => {
  const { app, page, gateway, close, dataDir, restart } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const kept = join(dataDir, "Computer", "keep.txt");
    writeFileSync(kept, "mine");
    const draft = join(dataDir, "Mod drafts", "theme.css");
    mkdirSync(dirname(draft), { recursive: true });
    writeFileSync(draft, "body {}\n");
    // A bot in the middle of a long turn gets stopped, not waited on.
    await page.getByTestId("composer").fill("Take your time with this");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Working on it")
    ).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Data" }).click();
    await expect(page.getByText(dataDir)).toBeVisible();
    await shot(page, "data-tab");

    // The app relaunches itself when it's done; the test opens it again instead.
    await app.evaluate(({ app: electronApp }) => {
      electronApp.relaunch = () => undefined;
    });
    await page.getByText("Delete all data…").click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText("Delete all data?")).toBeVisible();
    await shot(page, "delete-dialog");
    const exited = app.waitForEvent("close");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await exited;

    expect(existsSync(join(dataDir, "not-grok-bot.db"))).toBe(false);
    expect(existsSync(join(dataDir, "logs"))).toBe(false);
    expect(existsSync(join(dataDir, "Partitions"))).toBe(false);
    expect(existsSync(dirname(draft))).toBe(false);
    expect(readFileSync(kept, "utf8")).toBe("mine");

    const fresh = await restart();
    await expect(
      fresh.page.getByRole("button", { name: "Get started" })
    ).toBeVisible();
    await shot(fresh.page, "after-delete");
    const log = readFileSync(join(dataDir, "logs", "main.log"), "utf8");
    expect(log).toContain("starting");
    expect(log).not.toContain("Deleting all data");
  } finally {
    await close();
  }
});

test("a failed turn is logged without what was said", async () => {
  const { page, gateway, close, dataDir } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByTestId("composer").fill("Secret plans, fail this turn");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Mock gateway refused this")
    ).toBeVisible();

    const log = readFileSync(join(dataDir, "logs", "main.log"), "utf8");
    expect(log).toContain("[turn] Chief of Staff's turn failed on gateway");
    expect(log).toContain("Mock gateway refused this");
    expect(log).not.toContain("Secret plans");
  } finally {
    await close();
  }
});
