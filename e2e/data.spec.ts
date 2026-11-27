import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import { FOUND_TOKEN } from "./mock-gateway";

const NGB = join(import.meta.dirname, "..", "out", "cli", "ngb");

type Bridge = {
  ngb: { invoke: (method: string, ...args: unknown[]) => Promise<unknown> };
};

/** Calls the app's API the way its window does. */
function invoke<T>(page: Page, method: string, ...args: unknown[]) {
  return page.evaluate(
    ([name, rest]) =>
      (globalThis as unknown as Bridge).ngb.invoke(name, ...rest),
    [method, args] as const
  ) as Promise<T>;
}

/** What `ngb chat` prints for the first bot, the way another agent reads it. */
function ngbChat(dataDir: string) {
  return new Promise<string>((done, fail) => {
    execFile(
      NGB,
      ["chat", "Chief of Staff"],
      { env: { ...process.env, NGB_DATA_DIR: dataDir } },
      (error, stdout) => (error ? fail(error) : done(stdout))
    );
  });
}

const TITLE = /^# Chat with /u;
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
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
    expect(existsSync(dirname(draft))).toBe(false);
    expect(readFileSync(kept, "utf8")).toBe("mine");
    // Chromium writes the bots' browser profile again as the app quits, after
    // the wipe; the next start removes whatever it wrote before opening it.
    const leftover = join(dataDir, "Partitions", "computer", "left-on-quit");
    mkdirSync(dirname(leftover), { recursive: true });
    writeFileSync(leftover, "");

    const fresh = await restart();
    await expect(
      fresh.page.getByRole("button", { name: "Get started" })
    ).toBeVisible();
    await shot(fresh.page, "after-delete");
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(join(dataDir, "deleting.json"))).toBe(false);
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
    // What failed, not the gateway's words: a body can quote the request.
    expect(log).toContain("HTTP 400 from 127.0.0.1");
    expect(log).not.toContain("Mock gateway refused this");
    expect(log).not.toContain("Secret plans");
  } finally {
    await close();
  }
});

test("secrets in a denied command or a gateway's error stay out of history, exports, ngb and the log", async () => {
  const { app, page, gateway, close, dataDir } = await launchApp();
  const key = "opaque-e2e-7Qz9Lm2Vx";
  try {
    await onboard(page, gateway.url);
    await invoke(page, "saveGateway", {
      preset: "custom",
      baseURL: gateway.url,
      model: "mock-model",
      vision: true,
      apiKey: key,
    });
    const timeline = page.getByTestId("timeline");
    const composer = page.getByTestId("composer");
    await composer.fill("Check my GitHub login");
    await composer.press("Enter");
    // The human sees exactly what would run while deciding.
    await expect(
      timeline.getByText(FOUND_TOKEN, { exact: false })
    ).toBeVisible();
    await timeline.getByRole("button", { name: "Deny" }).click();
    await expect(
      timeline.getByText("That needs your OK, so I'll leave it.")
    ).toBeVisible();
    await expect(timeline.getByText(FOUND_TOKEN, { exact: false })).toHaveCount(
      0
    );

    await composer.fill("Echo my key");
    await composer.press("Enter");
    await expect(timeline.getByText("isn't valid here")).toBeVisible();
    await expect(timeline.getByText(key, { exact: false })).toHaveCount(0);

    // The next turn's history.
    await composer.fill("Anything else?");
    await composer.press("Enter");
    await expect(timeline.getByText("Got it.").last()).toBeVisible();
    const history = JSON.stringify(gateway.requests.at(-1));
    expect(history).toContain("Asked for approval to run a command");
    expect(history).not.toContain(FOUND_TOKEN);

    // The Markdown export and ngb chat.
    const target = join(dataDir, "export.md");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () =>
        Promise.resolve({ canceled: false, filePath });
    }, target);
    const conversationId = await page
      .locator("[data-conversation]")
      .first()
      .getAttribute("data-conversation");
    await invoke(page, "exportChat", conversationId);
    const exported = readFileSync(target, "utf8");
    const chat = await ngbChat(dataDir);
    for (const surface of [exported, chat]) {
      expect(surface).toContain("api.github.com");
      expect(surface).toContain("isn't valid here");
      expect(surface).not.toContain(FOUND_TOKEN);
      expect(surface).not.toContain(key);
    }

    const log = readFileSync(join(dataDir, "logs", "main.log"), "utf8");
    expect(log).toContain("[turn] Chief of Staff's turn failed on gateway");
    expect(log).toContain("HTTP 401");
    expect(log).not.toContain(key);
    expect(log).not.toContain("isn't valid here");
  } finally {
    await close();
  }
});
