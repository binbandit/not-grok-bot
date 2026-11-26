import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

test("onboard, meet a bot, and answer its question", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");

    await page.getByTestId("composer").fill("Pick a drink for me");
    await page.getByTestId("composer").press("Enter");
    await expect(timeline.getByText("Which one?")).toBeVisible();

    await timeline.getByRole("button", { name: "Coffee" }).click();
    await expect(timeline.getByText("B: Coffee")).toBeVisible();
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();
    await expect(page.locator("[data-conversation]").first()).toContainText(
      "Coffee it is."
    );

    // The native menu drives the app: File → New Chat opens the sheet.
    await app.evaluate(({ Menu }) => {
      const file = Menu.getApplicationMenu()?.items.find(
        (item) => item.label === "File"
      );
      file?.submenu?.items.find((item) => item.label === "New Chat")?.click();
    });
    await expect(
      page.getByRole("dialog").getByText("Create new Bot")
    ).toBeVisible();
  } finally {
    await close();
  }
});
