import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

const PICKING_UP = /is picking up where it left off/u;

test("a bot cut off by quitting the app picks up where it left off", async () => {
  const { page, gateway, restart, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByTestId("composer").fill("Take your time on this one");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Working on it")
    ).toBeVisible();

    const { page: reopened } = await restart();
    const timeline = reopened.getByTestId("timeline");
    await expect(timeline.getByText(PICKING_UP)).toBeVisible();
    await expect(timeline.getByText("Back on it.")).toBeVisible();
    // Quitting isn't the human pressing Stop.
    await expect(timeline.getByText("stopped", { exact: false })).toHaveCount(
      0
    );
  } finally {
    await close();
  }
});
