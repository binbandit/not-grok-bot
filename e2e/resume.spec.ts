import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import { row, send } from "./project-helpers";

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

test("a teammate cut off while handling a hand-off picks it back up", async () => {
  const { page, gateway, restart, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Researcher" })
      .click();
    await expect(row(page, "Researcher")).toContainText("What should I start");

    // The Chief of Staff hands work to the Researcher, who is still on it when the app quits.
    await row(page, "Chief of Staff").click();
    await send(page, "Hand this to the Researcher");
    await row(page, "Researcher").click();
    await expect(
      page.getByTestId("timeline").getByText("Working on it")
    ).toBeVisible();

    const { page: reopened } = await restart();
    await row(reopened, "Researcher").click();
    const timeline = reopened.getByTestId("timeline");
    await expect(timeline.getByText(PICKING_UP)).toBeVisible();
    await expect(timeline.getByText("Back on it.")).toBeVisible();
    // Nobody is waiting on the reply anymore, so it goes back as a message.
    expect(
      gateway.requests.some((messages) =>
        JSON.stringify(messages.at(-1)).includes(
          "send Chief of Staff your answer with message_bot"
        )
      )
    ).toBe(true);
    // And the Chief of Staff, picking up too, waits for that answer instead of asking again.
    expect(
      gateway.requests.some((messages) =>
        JSON.stringify(messages.at(-1)).includes(
          "Researcher is still on what you asked and will message you the answer. Don't ask again."
        )
      )
    ).toBe(true);
  } finally {
    await close();
  }
});
