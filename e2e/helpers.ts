import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { _electron as electron, expect } from "@playwright/test";
import { startMockGateway } from "./mock-gateway";

const MODEL_FIELD = /gpt-5.4-mini/u;
const CONNECTED = /Connected · replied “ready”/u;

/**
 * Launches the built app with a throwaway profile and home folder, pointed at a
 * scripted gateway. `env` adds to its environment (NGB_HOME picks another home).
 */
export async function launchApp({
  env = {},
}: {
  env?: Record<string, string>;
} = {}) {
  const gateway = await startMockGateway();
  const dataDir = mkdtempSync(join(tmpdir(), "ngb-e2e-"));
  // Never the real ~/.config/not-grok-bot. Inside dataDir, so it goes with it.
  const { NGB_HOME: home = join(dataDir, "home") } = env;
  const start = async () => {
    const app = await electron.launch({
      args: ["."],
      // NGB_BACKGROUND keeps test windows from taking focus away from whoever is using the Mac.
      env: {
        ...process.env,
        NGB_BACKGROUND: "1",
        NGB_HOME: home,
        NGB_SAFE_MODE: "0",
        ...env,
        NGB_DATA_DIR: dataDir,
      },
    });
    return { app, page: await app.firstWindow() };
  };
  let session = await start();
  return {
    ...session,
    gateway,
    /** The app's data folder (NGB_DATA_DIR). */
    dataDir,
    /** The app's home folder (NGB_HOME): AGENTS.md, theme.css, mods/. */
    home,
    /** Quits and opens the app again on the same profile. */
    async restart() {
      await session.app.close();
      session = await start();
      return session;
    },
    async close() {
      await session.app.close();
      gateway.server.closeAllConnections();
      gateway.server.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Walks through onboarding with the mock gateway and hires the first ready-made bot. */
export async function onboard(page: Page, gatewayUrl: string) {
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByPlaceholder("Your name").fill("Sam");
  await page.getByRole("button", { name: "Custom" }).click();
  await page
    .getByPlaceholder("https://your-gateway.example.com/v1")
    .fill(gatewayUrl);
  await page.getByPlaceholder(MODEL_FIELD).fill("mock-model");
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText(CONNECTED)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Start Chat" }).click();
  await expect(
    page.getByTestId("timeline").getByText("Hi! What should I start on?")
  ).toBeVisible();
}
