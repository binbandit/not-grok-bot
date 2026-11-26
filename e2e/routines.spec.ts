import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

const INTRO = "Hi! What should I start on?";
const NEWS = "Main is red: the build job fails at Run tests.";
const QUIET_LINE = /^Checked CI on main at \d+:\d\d\s?[AP]M, nothing new$/u;

type Item = { kind: string; text?: string; quietRun?: unknown };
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

const row = (page: Page, name: string) =>
  page.locator("[data-conversation]").filter({ hasText: name });
const dockBadge = (app: ElectronApplication) =>
  app.evaluate(({ app: electronApp }) => electronApp.dock?.getBadge());

/** Onboards with the Chief of Staff, then hires a Researcher whose chat stays open while routines run elsewhere. */
async function setUp(page: Page, gatewayUrl: string) {
  await onboard(page, gatewayUrl);
  await page.getByRole("button", { name: "New chat (⌘N)" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Researcher" })
    .click();
  await expect(row(page, "Researcher")).toContainText(INTRO);
  // Reading both intros leaves nothing unread to start from.
  await row(page, "Chief of Staff").click();
  await row(page, "Researcher").click();
  const { bots } = await invoke<{ bots: { id: string; name: string }[] }>(
    page,
    "bootstrap"
  );
  const chief = bots.find((bot) => bot.name === "Chief of Staff");
  if (!chief) {
    throw new Error("The Chief of Staff wasn't hired.");
  }
  return chief.id;
}

/** Runs a routine as its schedule would and waits until the bot's chat shows `done`. */
async function runRoutine(
  page: Page,
  botId: string,
  routineId: string,
  done: (items: Item[]) => boolean
) {
  await invoke(page, "runRoutine", routineId);
  await expect
    .poll(async () =>
      done(await invoke<Item[]>(page, "listItems", `dm:${botId}`))
    )
    .toBe(true);
}

test("a routine that finds nothing new stays quiet and leaves one faint line", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    const botId = await setUp(page, gateway.url);
    const routine = await invoke<{ id: string }>(page, "saveRoutine", null, {
      botId,
      name: "Watch CI",
      instructions: "Check for news: none",
      cron: "0 9 * * 1",
    });
    const quietLines = (items: Item[]) =>
      items.filter((item) => item.quietRun).length;
    await runRoutine(
      page,
      botId,
      routine.id,
      (items) => quietLines(items) === 1
    );
    await runRoutine(
      page,
      botId,
      routine.id,
      (items) => items.at(-1)?.quietRun !== undefined
    );

    // Nothing to read: the chat isn't unread, its preview kept, the Dock clear.
    await expect.poll(() => dockBadge(app)).toBe("");
    await expect(row(page, "Chief of Staff")).toContainText(INTRO);
    await expect(row(page, "Chief of Staff").locator(".bg-link")).toHaveCount(
      0
    );

    // Two quiet checks leave a single line; what they did folds away under it.
    await row(page, "Chief of Staff").click();
    const timeline = page.getByTestId("timeline");
    const line = timeline.locator("[data-quiet-run]");
    await expect(line).toHaveCount(1);
    await expect(line.getByRole("button")).toHaveText(QUIET_LINE);
    await expect(timeline.getByText('Running routine "Watch CI"')).toHaveCount(
      0
    );
    await expect(timeline.getByText("Ran git status")).toHaveCount(0);
    await line.getByRole("button").click();
    await expect(line.getByText("Ran git status")).toBeVisible();

    // What it noted for next time is in the routine's details.
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByText("Watch CI").click();
    await expect(page.getByLabel("Notes for next run")).toHaveValue(
      "last main run: 9912"
    );
  } finally {
    await close();
  }
});

test("a routine with news posts in its chat, which turns unread", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    const botId = await setUp(page, gateway.url);
    const routine = await invoke<{ id: string }>(page, "saveRoutine", null, {
      botId,
      name: "Watch CI",
      instructions: "Check for news: some",
      cron: "0 9 * * 1",
    });
    await runRoutine(page, botId, routine.id, (items) =>
      items.some((item) => item.text === NEWS)
    );

    await expect(row(page, "Chief of Staff")).toContainText(NEWS);
    await expect(row(page, "Chief of Staff").locator(".bg-link")).toHaveCount(
      1
    );
    await expect.poll(() => dockBadge(app)).toBe("1");

    await row(page, "Chief of Staff").click();
    const timeline = page.getByTestId("timeline");
    await expect(
      timeline.getByText('Running routine "Watch CI"')
    ).toBeVisible();
    await expect(timeline.getByText(NEWS)).toBeVisible();
    await expect(timeline.locator("[data-quiet-run]")).toHaveCount(0);
    await expect.poll(() => dockBadge(app)).toBe("");
  } finally {
    await close();
  }
});
