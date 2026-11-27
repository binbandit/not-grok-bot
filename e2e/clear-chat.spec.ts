import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Clearing a bot's chat (right-click it in the sidebar) empties it on screen
// at once, while it's open, and what's said next starts the chat afresh.

const INTRO = "Hi! What should I start on?";
const REPLY = "Coffee it is.";

test("clearing the open chat empties it, and the next reply shows on its own", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");
    const composer = page.getByTestId("composer");
    await composer.fill("Coffee please");
    await composer.press("Enter");
    await expect(timeline.getByText(REPLY)).toBeVisible();

    await page
      .locator("aside [data-conversation]")
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Clear conversation" }).click();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(timeline.getByText(INTRO)).toHaveCount(0);
    await expect(timeline.getByText(REPLY)).toHaveCount(0);
    await expect(timeline.getByText("Coffee please")).toHaveCount(0);

    await composer.fill("Coffee again");
    await composer.press("Enter");
    await expect(timeline.getByText(REPLY)).toHaveCount(1);
    await expect(timeline.getByText("Coffee again")).toBeVisible();
    await expect(timeline.getByText(INTRO)).toHaveCount(0);
  } finally {
    await close();
  }
});
