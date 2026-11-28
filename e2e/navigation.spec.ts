import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard, pickMenu } from "./helpers";

// Getting around by keyboard: ⌘K to any chat, setting or action, ⌘/ for
// every shortcut, search that opens on the message it found, and chats that
// say in the sidebar when they're waiting on you.

const INTRO = "Hi! What should I start on?";
/** The ring a message opened from search wears for a moment. */
const FOUND = /\bfound\b/u;

const row = (page: Page, name: string) =>
  page.locator("[data-conversation]").filter({ hasText: name });
const composer = (page: Page) => page.getByTestId("composer");
const switcher = (page: Page) => page.getByTestId("switcher");

async function hire(app: ElectronApplication, page: Page, name: string) {
  await pickMenu(app, "File", "New Chat");
  await page.getByRole("dialog").getByRole("button", { name }).click();
  await expect(row(page, name)).toContainText(INTRO);
}

async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Opens ⌘K, types `query` and picks the top row. */
async function goTo(app: ElectronApplication, page: Page, query: string) {
  await pickMenu(app, "View", "Go To…");
  await switcher(page).fill(query);
  await switcher(page).press("Enter");
  await expect(switcher(page)).toHaveCount(0);
}

test("⌘K reaches any chat, setting or action, and ⌘/ lists every shortcut", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await hire(app, page, "Researcher");

    // With nothing typed, the chat before this one is on top: ⌘K ↩ goes back.
    await pickMenu(app, "View", "Go To…");
    await expect(page.getByRole("option").first()).toContainText(
      "Chief of Staff"
    );
    await switcher(page).press("Enter");
    await expect(composer(page)).toHaveAttribute(
      "placeholder",
      "Ask Chief of Staff"
    );
    // Typing goes straight to the chat it opened.
    await expect(composer(page)).toBeFocused();

    await goTo(app, page, "researc");
    await expect(composer(page)).toHaveAttribute(
      "placeholder",
      "Ask Researcher"
    );

    // A setting by what's in it.
    await goTo(app, page, "chatgpt");
    const settings = page.getByRole("dialog");
    await expect(
      settings.getByRole("heading", { name: "Models", exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);

    // ↓ moves to the next row; pressed again, ⌘K closes.
    await pickMenu(app, "View", "Go To…");
    await switcher(page).fill("show");
    await switcher(page).press("ArrowDown");
    await expect(page.getByRole("option", { selected: true })).toContainText(
      "Show computer"
    );
    await pickMenu(app, "View", "Go To…");
    await expect(switcher(page)).toHaveCount(0);

    // The panels have shortcuts of their own.
    await pickMenu(app, "View", "Details");
    await expect(
      page.getByRole("button", { name: "Instructions" })
    ).toBeVisible();
    await pickMenu(app, "View", "Details");
    await expect(
      page.getByRole("button", { name: "Instructions" })
    ).toHaveCount(0);

    await pickMenu(app, "Help", "Keyboard Shortcuts");
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText("Keyboard shortcuts");
    await expect(sheet).toContainText("Go to any chat, project or setting");
    await expect(sheet).toContainText("Show or hide details");
  } finally {
    await close();
  }
});

test("a chat waiting on you says what for, in the sidebar and in ⌘K, until it's answered", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const chief = row(page, "Chief of Staff");

    await send(page, "Check my GitHub login");
    await expect(chief.getByTestId("waiting")).toHaveText(
      "Needs approval: run a command"
    );
    await hire(app, page, "Researcher");
    await pickMenu(app, "View", "Go To…");
    await expect(page.getByRole("dialog")).toContainText("Needs you");
    await expect(page.getByRole("option").first()).toContainText(
      "Needs approval: run a command"
    );
    await switcher(page).press("Enter");
    await page.getByRole("button", { name: "Deny" }).click();
    await expect(chief.getByTestId("waiting")).toHaveCount(0);

    await send(page, "pick a drink");
    await expect(chief.getByTestId("waiting")).toHaveText("Which one?");
    await page.getByRole("button", { name: "Tea" }).click();
    await expect(chief.getByTestId("waiting")).toHaveCount(0);
  } finally {
    await close();
  }
});

test("search picks by keyboard and opens the chat on the message it found", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await send(page, "plan the week");
    await expect(page.getByTestId("timeline").getByText("Rest")).toBeVisible();
    // Enough after it that the chat opens scrolled past it.
    for (let i = 0; i < 14; i++) {
      // biome-ignore lint/performance/noAwaitInLoops: one message after another, like a person.
      await send(page, `Coffee number ${i}`);
    }
    await expect(
      page.getByTestId("timeline").getByText("Coffee it is.")
    ).toHaveCount(14);
    await hire(app, page, "Researcher");

    await pickMenu(app, "View", "Search Messages");
    await page.getByTestId("search").fill("plan the week");
    await page.getByTestId("search").press("Enter");
    await expect(composer(page)).toHaveAttribute(
      "placeholder",
      "Ask Chief of Staff"
    );
    const found = page
      .locator("[data-item-id]")
      .filter({ hasText: "plan the week" });
    await expect(found).toBeInViewport();
    await expect(found).toHaveClass(FOUND);
  } finally {
    await close();
  }
});

test("an error that says where to fix it opens Settings there", async () => {
  const { page, close } = await launchApp();
  try {
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByPlaceholder("Your name").fill("Sam");
    await page.getByRole("button", { name: "Set this up later" }).click();
    await page.getByRole("button", { name: "Start chat" }).click();
    const error = page
      .getByTestId("timeline")
      .getByText(
        "No AI gateway is set up yet. Open Settings → Models to connect one."
      );
    await expect(error).toBeVisible();
    await page.getByRole("button", { name: "Fix it" }).click();
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: "Models" })
    ).toBeVisible();
  } finally {
    await close();
  }
});

test("a new bot offers first things to say, which fill the composer and go once you've said something", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const starters = page.getByTestId("starters");
    await starters
      .getByRole("button", { name: "Plan my week with me" })
      .click();
    await expect(composer(page)).toHaveValue("Plan my week with me");
    await expect(composer(page)).toBeFocused();
    // Nothing goes until you send it.
    await expect(
      page.getByTestId("timeline").getByText("Plan my week with me")
    ).toHaveCount(0);
    await composer(page).press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Plan my week with me")
    ).toBeVisible();
    await expect(starters).toHaveCount(0);
  } finally {
    await close();
  }
});
