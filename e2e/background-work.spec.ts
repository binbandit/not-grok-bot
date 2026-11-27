import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Background work (routine runs here) waits for the bot's own plan instead of
// draining the others, and stops at a bot's daily cap, while what the human
// sends still moves to the next plan and is never capped. Against the fake
// Copilot (whose requests run out on "spend my requests") and the fake Codex.

const WAITS =
  /^GitHub Copilot's plan limit is reached until .+, so this waits for it$/u;
const HAND_OFF =
  /^GitHub Copilot's plan limit is reached until .+, so ChatGPT took this turn$/u;
const COPILOT_HOLD = /^Waits for your GitHub Copilot plan to reset /u;
const CAPPED = "Stopped for today after 10 turns. It starts again tomorrow.";
const CAP = 10;

type Item = { kind: string; text?: string };
type Bridge = {
  ngb: { invoke: (method: string, ...args: unknown[]) => Promise<unknown> };
};

/** Calls the app's API the way its window does. */
function invoke<T>(page: Page, method: string, ...args: unknown[]) {
  return page.evaluate(
    ([name, rest]) =>
      (globalThis as unknown as Bridge).ngb.invoke(name, ...rest),
    [method, args] as const
  ) as Promise<T>;
}

/** The turns the app started on the fake Codex. */
function codexTurns(dataDir: string) {
  const log = join(dataDir, "Codex", "requests.jsonl");
  return existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes('"method":"turn/start"')).length
    : 0;
}

async function firstBotId(page: Page) {
  const { bots } = await invoke<{ bots: { id: string }[] }>(page, "bootstrap");
  const [bot] = bots;
  if (!bot) {
    throw new Error("No bot was hired.");
  }
  return bot.id;
}

/** Turns a plan's "takes over" switch on or off, whatever it was. */
async function setTakesOver(page: Page, name: string, on: boolean) {
  const toggle = page.getByRole("switch", { name: `${name} takes over` });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test("a routine waits for its own plan while the human's message moves to the next one", async () => {
  const { page, gateway, dataDir, close } = await launchApp({
    env: { FAKE_COPILOT_USER: "sam-hub", FAKE_CODEX_SIGNED_IN: "1" },
  });
  try {
    await onboard(page, gateway.url);
    const botId = await firstBotId(page);

    // The team thinks with Copilot, then ChatGPT.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Models" }).click();
    await page
      .getByRole("button", { name: "GitHub Copilot", exact: true })
      .click();
    await expect(page.getByText("Signed in · sam-hub")).toBeVisible();
    await page.getByRole("button", { name: "Save" }).click();
    await setTakesOver(page, "ChatGPT", true);
    await setTakesOver(page, "AI gateway", false);
    await page.keyboard.press("Escape");

    // A routine run that finds Copilot's requests used up waits instead of hopping to ChatGPT.
    const routine = await invoke<{ id: string }>(page, "saveRoutine", null, {
      botId,
      name: "Spend check",
      instructions: "Please spend my requests",
      cron: "0 9 * * 1",
    });
    await invoke(page, "runRoutine", routine.id);
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText(WAITS)).toHaveCount(1);
    expect(codexTurns(dataDir)).toBe(0);

    // The details say what it waits for and until when.
    await page.getByRole("button", { name: "Details" }).click();
    const usage = page.getByTestId("bot-usage");
    await expect(usage.getByTestId("background-hold")).toHaveText(COPILOT_HOLD);
    // A run that only waited didn't run, so its row says nothing about today.
    const spendCheck = page
      .getByTestId("details")
      .getByRole("button", { name: "Spend check" });
    await expect(spendCheck).toHaveText("Spend checkEvery Monday at 9:00 AM");

    // The human's own message still moves on, and says so once.
    const composer = page.getByTestId("composer");
    await composer.fill("Coffee?");
    await composer.press("Enter");
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();
    await expect(timeline.getByText(HAND_OFF)).toHaveCount(1);
    expect(codexTurns(dataDir)).toBe(1);

    // The routine is still waiting: it never ran on ChatGPT.
    const items = await invoke<Item[]>(page, "listItems", `dm:${botId}`);
    expect(
      items.filter((item) => item.text?.startsWith("Running routine"))
    ).toHaveLength(1);
    await expect(usage.getByTestId("background-hold")).toHaveText(COPILOT_HOLD);
    expect(codexTurns(dataDir)).toBe(1);
  } finally {
    await close();
  }
});

test("a bot's daily cap stops its background work for the day, never what the human sends", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const botId = await firstBotId(page);
    await page.getByRole("button", { name: "Details" }).click();
    const usage = page.getByTestId("bot-usage");
    // The hello it said when it was hired was the human's doing, so it isn't background work.
    await expect(usage.getByText("Turns", { exact: true })).toBeVisible();
    await expect(usage.getByText("1", { exact: true })).toBeVisible();
    await usage
      .getByRole("combobox", { name: "Daily limit" })
      .selectOption(String(CAP));

    const routine = await invoke<{ id: string }>(page, "saveRoutine", null, {
      botId,
      name: "Check in",
      instructions: "Say how the week is going",
      cron: "0 9 * * 1",
    });
    const replies = async () =>
      (await invoke<Item[]>(page, "listItems", `dm:${botId}`)).filter(
        (item) => item.kind === "bot" && item.text === "Got it."
      ).length;
    for (let run = 1; run <= CAP; run += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: each run waits for the last, as a schedule would.
      await invoke(page, "runRoutine", routine.id);
      await expect.poll(replies).toBe(run);
    }
    // Each routine says on its own row how often it ran today.
    await expect(
      page.getByTestId("details").getByRole("button", { name: "Check in" })
    ).toHaveText("Check inEvery Monday at 9:00 AM · Ran 10 times today");

    // One more run doesn't reach the model, and the details say why.
    const sent = gateway.requests.length;
    await invoke(page, "runRoutine", routine.id);
    await expect(usage.getByTestId("background-hold")).toHaveText(CAPPED);
    expect(gateway.requests.length).toBe(sent);
    expect(await replies()).toBe(CAP);

    // What the human sends still gets an answer.
    const composer = page.getByTestId("composer");
    await composer.fill("Coffee?");
    await composer.press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Coffee it is.")
    ).toBeVisible();
    expect(await replies()).toBe(CAP);
    await expect(usage.getByTestId("background-hold")).toHaveText(CAPPED);
  } finally {
    await close();
  }
});
