import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// The page's own globals, for the speech stub (e2e compiles without the DOM lib).
declare const speechSynthesis: { speak: (utterance: { text: string }) => void };
declare const document: { body: { dataset: Record<string, string> } };

const ADD_PROJECT = /Add a project/u;
const REPO_CHIEF = /ngb-repo-\w+ Chief/u;
const INTRO = "Hi! What should I start on?";

/** Picks an item from the app menu, the way a click (or its shortcut) would. */
async function pickMenu(app: ElectronApplication, menu: string, label: string) {
  await app.evaluate(
    ({ Menu }, [menuLabel, itemLabel]) => {
      const item = Menu.getApplicationMenu()
        ?.items.find((top) => top.label === menuLabel)
        ?.submenu?.items.find((entry) => entry.label === itemLabel);
      if (!item) {
        throw new Error(`No menu item ${menuLabel} → ${itemLabel}`);
      }
      item.click();
    },
    [menu, label] as const
  );
}

/** Hires a ready-made bot from the New Chat sheet and waits for it to say hi. */
async function hire(app: ElectronApplication, page: Page, name: string) {
  await pickMenu(app, "File", "New Chat");
  await page.getByRole("dialog").getByRole("button", { name }).click();
  await expect(row(page, name)).toContainText(INTRO);
}

const row = (page: Page, name: string) =>
  page.locator("[data-conversation]").filter({ hasText: name });
const intro = (page: Page) => page.getByTestId("timeline").getByText(INTRO);
const openChat = (page: Page) =>
  page.locator("[data-conversation][aria-current]");
const dockBadge = (app: ElectronApplication) =>
  app.evaluate(({ app: electronApp }) => electronApp.dock?.getBadge());

test("⌘1 to ⌘9 and ⌥⌘↑/↓ walk the chats in sidebar order", async () => {
  const { app, page, gateway, close } = await launchApp();
  // A project sits above the chats, so its chief is ⌘1.
  const repo = mkdtempSync(join(tmpdir(), "ngb-repo-"));
  try {
    await onboard(page, gateway.url);
    await hire(app, page, "Researcher");
    await hire(app, page, "Writer");

    writeFileSync(join(repo, "README.md"), "demo\n");
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
        { cwd: repo }
      );
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "init");
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = () =>
        Promise.resolve({ canceled: false, filePaths: [path] });
    }, repo);
    await pickMenu(app, "File", "New Chat");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: ADD_PROJECT })
      .click();
    await expect(row(page, "Chief").first()).toContainText(REPO_CHIEF);
    await expect(row(page, "ngb-repo")).toContainText(INTRO);

    // Top to bottom: the repo's chief, then Writer, Researcher, Chief of Staff (newest first).
    await pickMenu(app, "Window", "Chat 2");
    await expect(openChat(page)).toContainText("Writer");
    await pickMenu(app, "Window", "Chat 4");
    await expect(openChat(page)).toContainText("Chief of Staff");
    await pickMenu(app, "Window", "Chat 1");
    await expect(openChat(page)).toContainText(REPO_CHIEF);

    // There's no ninth chat and nothing above the first, so these stay put
    // (were either to move, the next step down would land somewhere else).
    await pickMenu(app, "Window", "Chat 9");
    await pickMenu(app, "Window", "Previous Chat");
    await pickMenu(app, "Window", "Next Chat");
    await expect(openChat(page)).toContainText("Writer");
    await pickMenu(app, "Window", "Next Chat");
    await expect(openChat(page)).toContainText("Researcher");
    await pickMenu(app, "Window", "Previous Chat");
    await expect(openChat(page)).toContainText("Writer");

    // Folding the project hides its chief, so ⌘1 is the first chat in sight.
    await page.getByTitle(repo).click();
    await pickMenu(app, "Window", "Chat 1");
    await expect(openChat(page)).toContainText("Writer");
    await pickMenu(app, "Window", "Previous Chat");
    await expect(openChat(page)).toContainText("Writer");
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the Dock badge counts unread chats and clears when they're read", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await hire(app, page, "Researcher");
    // Whether the intros landed unread depends on window focus; opening each chat reads it.
    await row(page, "Chief of Staff").click();
    await row(page, "Researcher").click();
    await expect.poll(() => dockBadge(app)).toBe("");

    await row(page, "Chief of Staff").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect.poll(() => dockBadge(app)).toBe("1");

    await intro(page).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await expect.poll(() => dockBadge(app)).toBe("2");

    await row(page, "Chief of Staff").click();
    await expect.poll(() => dockBadge(app)).toBe("1");
    await row(page, "Researcher").click();
    await expect.poll(() => dockBadge(app)).toBe("");
  } finally {
    await close();
  }
});

test("text size scales chat bubbles and sticks across restarts", async () => {
  const { page, gateway, restart, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await expect(intro(page)).toHaveCSS("font-size", "14.5px");

    await page.getByRole("button", { name: "Settings" }).click();
    const slider = page.getByRole("slider", { name: "Text size" });
    await expect(slider).toHaveAttribute("aria-valuetext", "100%");
    await slider.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", "138%");
    // The preview takes the new size, and its bubble's padding grows with it.
    const sample = page
      .getByTestId("text-size-preview")
      .locator('[data-item-id="text-size-question"]');
    await expect(sample).toHaveCSS("font-size", "20.01px");
    await expect(sample).toHaveCSS("padding-top", "11.04px");
    await page.keyboard.press("Escape");
    await expect(intro(page)).toHaveCSS("font-size", "20.01px");

    const { page: reopened } = await restart();
    await expect(intro(reopened)).toHaveCSS("font-size", "20.01px");
  } finally {
    await close();
  }
});

test("a bot message can be read aloud as plain text, and stopped", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByTestId("composer").fill("Plan the week");
    await page.getByTestId("composer").press("Enter");
    const reply = page.getByTestId("timeline").getByText("the beta");
    await expect(reply).toBeVisible();

    // Catch what would be said instead of saying it.
    await page.evaluate(() => {
      speechSynthesis.speak = (utterance) => {
        document.body.dataset.spoken = utterance.text;
      };
    });
    await reply.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Read aloud" }).click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-spoken",
      "Plan. Ship the beta. Rest."
    );

    await reply.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Stop reading" }).click();
    await reply.click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Read aloud" })
    ).toBeVisible();
  } finally {
    await close();
  }
});

test("only web links leave the window, and a file never opens from it", async () => {
  const { app, page, close } = await launchApp();
  const folder = mkdtempSync(join(tmpdir(), "ngb-links-"));
  try {
    // During onboarding too, before any chat is there to catch a click.
    await expect(
      page.getByRole("button", { name: "Get started" })
    ).toBeVisible();
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = (url) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    const home = page.url();
    // A script a bot could link to: opened from the app, Terminal would run it.
    const script = join(folder, "run.command");
    writeFileSync(script, "#!/bin/sh\ntouch ran\n", { mode: 0o755 });
    const file = JSON.stringify(pathToFileURL(script).href);
    await page.evaluate(`window.open(${file})`);
    await page.evaluate(`location.href = ${file}`);
    await page.evaluate(`window.open("https://example.com/docs")`);
    await page.evaluate(`location.href = "https://example.com/pricing"`);
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as { opened?: string[] }).opened)
      )
      .toEqual(["https://example.com/docs", "https://example.com/pricing"]);
    // Asked of the window itself: Playwright keeps waiting on a navigation the
    // app cancelled.
    const shown = await app.evaluate(async ({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      return {
        url: win?.webContents.getURL(),
        loading: win?.webContents.isLoading(),
        text: await win?.webContents.executeJavaScript(
          "document.body.innerText"
        ),
      };
    });
    expect(shown).toMatchObject({ url: home, loading: false });
    expect(shown.text).toContain("Get started");
  } finally {
    await close();
    rmSync(folder, { recursive: true, force: true });
  }
});
