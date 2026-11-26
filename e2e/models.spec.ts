import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import { startMockGateway } from "./mock-gateway";

const PORTKEY_MODEL = /@openai-prod/u;
const RATE_LIMITED =
  "The AI gateway is rate limiting requests. Try again in a minute. It said: “Rate limit exceeded: free-models-per-min.”";
const CONNECTED = /Connected · replied/u;
const MODEL_FIELD = /gpt-5.4-mini/u;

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

test("the saved gateway key only goes to the gateway it was saved for", async () => {
  const { page, gateway, close } = await launchApp();
  const other = await startMockGateway();
  try {
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByRole("button", { name: "AI gateway", exact: true }).click();
    await page.getByRole("button", { name: "Custom", exact: true }).click();
    const baseURL = page.getByPlaceholder(
      "https://your-gateway.example.com/v1"
    );
    await baseURL.fill(gateway.url);
    await page.getByPlaceholder("sk-…").fill("sk-saved");
    await page.getByPlaceholder(MODEL_FIELD).fill("mock-model");
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText(CONNECTED)).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Start Chat" }).click();

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Models" }).click();
    // Same gateway: the saved key still lists its models.
    await expect(page.getByPlaceholder("•••••••• saved")).toBeVisible();
    await expect
      .poll(() =>
        gateway.headers.some(
          (headers) => headers.authorization === "Bearer sk-saved"
        )
      )
      .toBe(true);

    // Typing another gateway's URL, before any Save, must not hand it the key.
    await baseURL.fill(other.url);
    await expect.poll(() => other.headers.length).toBeGreaterThan(0);
    expect(other.headers[0]?.authorization).toBeUndefined();
    await expect(page.getByPlaceholder("sk-…")).toBeVisible();
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText(CONNECTED)).toBeVisible();
    // Saving it without a new key leaves no key for either gateway.
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByPlaceholder("sk-…")).toBeVisible();
    await baseURL.fill(gateway.url);
    await expect(page.getByPlaceholder("sk-…")).toBeVisible();
    const seen = gateway.headers.length;
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByText(CONNECTED)).toBeVisible();
    expect(
      gateway.headers.slice(seen).map((headers) => headers.authorization)
    ).not.toContain("Bearer sk-saved");
    expect(other.headers.map((headers) => headers.authorization)).toEqual(
      other.headers.map(() => undefined)
    );
  } finally {
    other.server.closeAllConnections();
    other.server.close();
    await close();
  }
});
