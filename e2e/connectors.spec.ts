import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

test("a local MCP connector's tools reach the bot", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Connectors" }).click();
    await page.getByRole("button", { name: "Add connector" }).click();
    await page.getByPlaceholder("Google Calendar").fill("Echo");
    await page.getByRole("button", { name: "Local (command)" }).click();
    await page
      .getByPlaceholder("npx -y @modelcontextprotocol/server-memory")
      .fill(`node ${join(import.meta.dirname, "echo-mcp.mjs")}`);
    await page.getByRole("button", { name: "Test", exact: true }).click();
    await expect(page.getByText("Connected. 1 tools: echo")).toBeVisible();
    await page.getByRole("button", { name: "Save" }).click();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("switch", { name: "Echo" }).click();
    await expect(page.getByRole("switch", { name: "Echo" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    await page.getByTestId("composer").fill("Use the echo tool");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("echo: hello")
    ).toBeVisible();
  } finally {
    await close();
  }
});
