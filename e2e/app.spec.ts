import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { startMockGateway } from "./mock-gateway";

const MODEL_FIELD = /gpt-5.4-mini/u;
const CONNECTED = /Connected · replied “ready”/u;

test("onboard, meet a bot, and answer its question", async () => {
  const gateway = await startMockGateway();
  const dataDir = mkdtempSync(join(tmpdir(), "ngb-e2e-"));
  const app = await electron.launch({
    args: ["."],
    env: { ...process.env, NGB_DATA_DIR: dataDir },
  });
  try {
    const page = await app.firstWindow();

    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByPlaceholder("Your name").fill("Sam");
    await page.getByRole("button", { name: "Custom" }).click();
    await page
      .getByPlaceholder("https://your-gateway.example.com/v1")
      .fill(gateway.url);
    await page.getByPlaceholder(MODEL_FIELD).fill("mock-model");
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText(CONNECTED)).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByText("Meet Your First Bot")).toBeVisible();
    await page.getByRole("button", { name: "Start Chat" }).click();

    const timeline = page.getByTestId("timeline");
    await expect(
      timeline.getByText("Hi! What should I start on?")
    ).toBeVisible();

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
    await app.close();
    gateway.server.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
