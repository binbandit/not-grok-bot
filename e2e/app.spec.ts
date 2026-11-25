import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

test("onboard, meet a bot, and answer its question", async () => {
  const { page, gateway, close } = await launchApp();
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
  } finally {
    await close();
  }
});
