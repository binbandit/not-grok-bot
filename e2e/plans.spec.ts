import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Keeping the team working when a plan runs out, today's usage, and first run
// picking the plan it finds, against the fake Claude Code, Codex and Copilot
// CLI that launchApp puts first on PATH.

const HAND_OFF =
  /^GitHub Copilot's plan limit is reached until .+, so ChatGPT took this turn$/u;
const COPILOT_OUT = /^Limit reached until /u;
// The fake's window resets in 2.5 hours, which is tomorrow late in the evening.
const CHATGPT_TODAY =
  /^2 turns · 3K tokens · 42% used · Resets (?:at|tomorrow at) \d{1,2}:\d{2}/u;
/** The order rows, numbered while they take turns. */
const COPILOT_THEN_CHATGPT = [
  /^1GitHub Copilot/u,
  /^2ChatGPT/u,
  /^Claude/u,
  /^AI gateway/u,
];
const CLAUDE_THEN_COPILOT = [
  /^1Claude.*Team default/u,
  /^2GitHub Copilot/u,
  /^ChatGPT/u,
  /^AI gateway/u,
];

/** Every request the app sent the fake Copilot, by method. */
function copilotRequests(dataDir: string, method: string) {
  const log = join(dataDir, "Copilot", "requests.jsonl");
  return existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes(`"method":"${method}"`)).length
    : 0;
}

async function openModels(page: Page) {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Models" }).click();
}

/** Turns a plan's "takes over" switch on or off, whatever it was. */
async function setTakesOver(page: Page, name: string, on: boolean) {
  const toggle = page.getByRole("switch", { name: `${name} takes over` });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test("a turn whose plan runs out moves to the next one with one quiet line, and later turns skip it", async () => {
  const { page, gateway, dataDir, close } = await launchApp({
    env: { FAKE_COPILOT_USER: "sam-hub", FAKE_CODEX_SIGNED_IN: "1" },
  });
  try {
    await onboard(page, gateway.url);

    // The team thinks with Copilot, then ChatGPT; the gateway stays out of it.
    await openModels(page);
    await page
      .getByRole("button", { name: "GitHub Copilot", exact: true })
      .click();
    await expect(page.getByText("Signed in · sam-hub")).toBeVisible();
    await page.getByRole("button", { name: "Save" }).click();
    await setTakesOver(page, "ChatGPT", true);
    await setTakesOver(page, "AI gateway", false);
    const plans = page.getByTestId("plan-order");
    await expect(plans.getByTestId("plan")).toHaveText(COPILOT_THEN_CHATGPT);
    await page.keyboard.press("Escape");

    const composer = page.getByTestId("composer");
    const timeline = page.getByTestId("timeline");
    await composer.fill("Please spend my requests");
    await composer.press("Enter");
    await expect(timeline.getByText("Got it.")).toBeVisible();
    await expect(timeline.getByText(HAND_OFF)).toHaveCount(1);

    // Copilot sits out until its requests reset, so the next turn goes straight to ChatGPT.
    const sent = copilotRequests(dataDir, "session.send");
    await composer.fill("Coffee?");
    await composer.press("Enter");
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();
    expect(copilotRequests(dataDir, "session.send")).toBe(sent);
    // The chat already knows, so it isn't told twice.
    await expect(timeline.getByText(HAND_OFF)).toHaveCount(1);

    // Settings → Models says who's out until when, and what each plan did today.
    await openModels(page);
    const copilot = plans
      .getByTestId("plan")
      .filter({ hasText: "GitHub Copilot" });
    await expect(copilot.getByTestId("plan-detail")).toHaveText(COPILOT_OUT);
    const chatgpt = plans.getByTestId("plan").filter({ hasText: "ChatGPT" });
    await expect(chatgpt.getByTestId("plan-detail")).toHaveText(CHATGPT_TODAY);
    await expect(
      page.getByText("Counted on this Mac. Nothing leaves it.")
    ).toBeVisible();
  } finally {
    await close();
  }
});

test("first run starts on the plan it finds signed in, with the others as backups", async () => {
  // Claude Code is signed in before the app first looks.
  const claude = mkdtempSync(join(tmpdir(), "ngb-fake-claude-"));
  writeFileSync(join(claude, "signed-in"), "");
  const { page, close } = await launchApp({
    env: { FAKE_CLAUDE_DIR: claude, FAKE_COPILOT_USER: "sam-hub" },
  });
  try {
    await page.getByRole("button", { name: "Get started" }).click();
    await expect(page.getByTestId("found")).toHaveText(
      "Claude Code is signed in. Bots will think with your Claude plan. When it runs out, GitHub Copilot takes over."
    );
    await expect(page.getByText("Signed in · sam@example.com")).toBeVisible();
    // The AI gateway stays one click away.
    await expect(
      page.getByRole("button", { name: "AI gateway", exact: true })
    ).toBeVisible();

    await page.getByPlaceholder("Your name").fill("Sam");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Start Chat" }).click();
    await expect(
      page.getByTestId("timeline").getByText("Hello from Claude.")
    ).toBeVisible();

    await openModels(page);
    await expect(page.getByTestId("plan-order").getByTestId("plan")).toHaveText(
      CLAUDE_THEN_COPILOT
    );
  } finally {
    await close();
  }
});
