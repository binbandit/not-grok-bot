import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

test("a bot can think with its own model on the same gateway", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    expect(gateway.models.at(-1)).toBe("mock-model");

    await page.getByRole("button", { name: "Details" }).click();
    const model = page.getByRole("combobox", { name: "Model" });
    await expect(model).toHaveAttribute("placeholder", "Default (mock-model)");
    await model.fill("mock-strong");
    await model.blur();

    await page.getByTestId("composer").fill("Hello");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Got it.")
    ).toBeVisible();
    expect(gateway.models.at(-1)).toBe("mock-strong");
  } finally {
    await close();
  }
});
