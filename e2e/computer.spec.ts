import type { ElectronApplication, Locator } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

/** Reads the search box on a bot's screen (the offscreen start page). */
const searchBoxValue = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const screen = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().startsWith("data:")
    );
    return screen?.webContents.executeJavaScript(
      'document.querySelector("input")?.value ?? ""'
    );
  });

/** The start page's search box sits just below the middle of the screen. */
async function clickSearchBox(screen: Locator) {
  const box = await screen.boundingBox();
  if (!box) {
    throw new Error("The screen isn't on the page.");
  }
  await screen.click({ position: { x: box.width / 2, y: box.height * 0.53 } });
}

test("take over a bot's screen, type into it, and teach it a task", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "Computer view" }).click();
    const screen = page.getByTestId("screen");
    await expect(screen.locator("img")).toBeVisible();

    // Take control and type into the start page's search box.
    await page.getByRole("button", { name: "Take control" }).click();
    await expect(page.getByText("You're in control")).toBeVisible();
    await clickSearchBox(screen);
    await page.keyboard.type("hello bot");
    await expect.poll(() => searchBoxValue(app)).toBe("hello bot");
    await page.getByRole("button", { name: "Hand back to bot" }).click();
    await expect(
      page.getByRole("button", { name: "Take control" })
    ).toBeVisible();

    // Teach a task: the demonstration becomes a draft skill to review.
    await page.getByRole("button", { name: "Teach a task" }).click();
    await expect(page.getByText("Watching and learning")).toBeVisible();
    await clickSearchBox(screen);
    await page.keyboard.type(" weekly report");
    await page
      .getByPlaceholder("What are you teaching? e.g. Export weekly signups")
      .fill("Find the weekly report");
    await page.getByRole("button", { name: "Stop and save skill" }).click();
    await expect(
      page.getByRole("dialog").getByRole("textbox").first()
    ).toHaveValue("Weekly report search");
  } finally {
    await close();
  }
});

/** The preload bridge, as the page sees it. */
type Bridge = {
  ngb: { invoke: (method: string, ...args: unknown[]) => Promise<unknown> };
};

test("keys still on their way to a screen that closes are dropped quietly", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await app.evaluate(() => {
      const errors: string[] = [];
      Object.assign(globalThis, { mainErrors: errors });
      process.on("uncaughtException", (error) => errors.push(String(error)));
    });
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "Computer view" }).click();
    await expect(page.getByTestId("screen").locator("img")).toBeVisible();
    await page.getByRole("button", { name: "Take control" }).click();
    await expect(page.getByText("You're in control")).toBeVisible();

    // The page loses focus, so the next key is held until it gets focus back...
    await app.evaluate(({ webContents }) => {
      for (const contents of webContents.getAllWebContents()) {
        if (contents.isOffscreen()) {
          void contents.executeJavaScript("window.blur()");
        }
      }
    });
    await page.getByTestId("screen").focus();
    await page.keyboard.press("a");
    // ...but its bot is removed (and its screen closed) before that happens.
    await page.evaluate(async () => {
      const { ngb } = globalThis as unknown as Bridge;
      const { bots } = (await ngb.invoke("bootstrap")) as {
        bots: { id: string }[];
      };
      await ngb.invoke("deleteBot", bots[0]?.id);
    });
    await page.waitForTimeout(500);
    expect(
      await app.evaluate(
        () => (globalThis as { mainErrors?: string[] }).mainErrors
      )
    ).toEqual([]);
  } finally {
    await close();
  }
});

test("closing the computer from its terminal keeps the window", async () => {
  const { page, gateway, close } = await launchApp();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "Computer view" }).click();
    const computer = page.getByTestId("computer");
    await computer.getByRole("button", { name: "Terminal" }).click();
    await expect(computer.getByText("No commands yet.")).toBeVisible();
    await computer.getByRole("button", { name: "Close" }).click();
    await expect(computer).toHaveCount(0);
    await expect(page.getByTestId("composer")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
