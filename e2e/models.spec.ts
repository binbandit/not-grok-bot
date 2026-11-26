import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

const PORTKEY_MODEL = /@openai-prod/u;
const RATE_LIMITED =
  "The AI gateway is rate limiting requests. Try again in a minute. It said: “Rate limit exceeded: free-models-per-min.”";
const CONNECTED = /Connected · replied/u;

test("a bot can think with a model of its own", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    expect(gateway.models.at(-1)).toBe("mock-model");

    await page.getByRole("button", { name: "Details" }).click();
    const thinksWith = page.getByRole("combobox", { name: "Thinks with" });
    await expect(thinksWith).toHaveValue("default");
    await thinksWith.selectOption("gateway");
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

test("Portkey gets its key in the x-portkey-api-key header", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByRole("button", { name: "AI gateway", exact: true }).click();
    await page.getByRole("button", { name: "Portkey", exact: true }).click();
    await expect(page.getByPlaceholder(PORTKEY_MODEL)).toBeVisible();
    // Point the preset at the mock gateway instead of api.portkey.ai.
    await page
      .getByPlaceholder("https://your-gateway.example.com/v1")
      .fill(gateway.url);
    await page.getByPlaceholder("Your Portkey API key").fill("pk-test");
    await page.getByPlaceholder(PORTKEY_MODEL).fill("@openai-prod/mock-model");
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText(CONNECTED)).toBeVisible();

    const chat = gateway.headers.findLast(
      (headers) => "x-portkey-api-key" in headers
    );
    expect(chat?.["x-portkey-api-key"]).toBe("pk-test");
    expect(chat?.authorization).toBeUndefined();
    expect(gateway.models.at(-1)).toBe("@openai-prod/mock-model");
  } finally {
    await close();
  }
});

test("a gateway's rate limit reads plainly in the chat", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByTestId("composer").fill("Rate limit me");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText(RATE_LIMITED)
    ).toBeVisible();
  } finally {
    await close();
  }
});
