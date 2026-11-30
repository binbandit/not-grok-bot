import { execFile } from "node:child_process";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { invoke } from "./burn/rig";
import { launchApp, onboard } from "./helpers";
import { row, send } from "./project-helpers";

// Reactions work like tapbacks in Messages. A bot answers a plain thanks with
// one, and that's its whole turn: one model call, nothing after it. Yours
// cost nothing: no bot wakes, and they read it in the chat next time.

const BOT = "Chief of Staff";
const NGB = join(import.meta.dirname, "..", "out", "cli", "ngb");
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;

type Snapshot = { bots: { id: string; name: string }[] };

/** A message in the open chat, with its reactions, by what it says. */
const message = (page: Page, text: string) =>
  page
    .getByTestId("timeline")
    .getByTestId("message")
    .filter({ has: page.getByText(text, { exact: true }) });

/** Waits until no bot is working, so any model call a turn would make has been made. */
async function settled(page: Page) {
  await expect
    .poll(
      async () =>
        Object.values(
          (
            await invoke<{ working: Record<string, string[]> }>(
              page,
              "bootstrap"
            )
          ).working
        ).flat().length,
      { intervals: [100] }
    )
    .toBe(0);
  // Long enough for a turn that wrongly carried on to ask the model again.
  await page.waitForTimeout(500);
}

/** Runs the real `ngb` against this app. */
function ngb(dataDir: string, ...args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      NGB,
      args,
      { env: { ...process.env, CI: "", NGB_FROM: "", NGB_DATA_DIR: dataDir } },
      (error, stdout) => (error ? fail(error) : done(stdout))
    );
  });
}

/** With NGB_SCREENSHOTS set, saves the window in light and dark at a text size. */
async function shot(page: Page, name: string) {
  if (!SCREENSHOTS) {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    // biome-ignore lint/performance/noAwaitInLoops: one look at a time.
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(SCREENSHOTS, `${name}-${colorScheme}.png`),
    });
  }
  await page.emulateMedia({ colorScheme: null });
}

test("a bot answers thanks with a 👍: one model call, no reply, nothing after", async () => {
  const { page, gateway, dataDir, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");
    await send(page, "Coffee");
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();
    await settled(page);

    const before = gateway.requests.length;
    const replies = await timeline.getByTestId("message").count();
    await send(page, "thanks");
    await expect(
      message(page, "thanks").getByTestId("reactions")
    ).toHaveAccessibleName(`Reactions: 👍 ${BOT}`);
    await settled(page);
    expect(gateway.requests.length - before).toBe(1);
    // Just your thanks: the bot said nothing.
    await expect(timeline.getByTestId("message")).toHaveCount(replies + 1);
    await shot(page, "bot-reaction");

    // Hovering shows who reacted.
    await message(page, "thanks").getByTestId("reactions").hover();
    await expect(page.getByRole("tooltip")).toHaveText(`👍${BOT}`);
    await shot(page, "who-reacted");

    // Its next turn reads the reaction as what it said.
    await send(page, "Coffee");
    await expect(timeline.getByText("Coffee it is.")).toHaveCount(2);
    const sent = gateway.requests.at(-1) ?? [];
    expect(sent.at(-2)).toEqual({
      role: "assistant",
      content: '[Reacted 👍 to "thanks"]',
    });

    // From the terminal (and to agents over MCP), the reaction is the answer.
    await settled(page);
    expect(await ngb(dataDir, "ask", BOT, "thanks")).toBe(
      `${BOT} reacted 👍 to your message.\n`
    );
    expect(await ngb(dataDir, "chat", BOT, "-n", "2")).toContain(
      `thanks\n👍 ${BOT}`
    );
  } finally {
    await close();
  }
});

test("your reaction wakes no bot, changes and comes off in the picker, and outlasts a restart", async () => {
  const { page, gateway, restart, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await send(page, "Coffee");
    const reply = message(page, "Coffee it is.");
    await expect(reply).toBeVisible();
    await settled(page);
    const before = gateway.requests.length;

    // Hovering a message shows the react button; its picker has the tapbacks.
    await reply.hover();
    await shot(page, "hover");
    await reply.getByRole("button", { name: "React", exact: true }).click();
    const picker = page.getByRole("group", { name: "React" });
    await shot(page, "picker");
    await expect(picker.getByRole("button")).toHaveText([
      "❤️",
      "👍",
      "👎",
      "😂",
      "‼️",
      "❓",
      "",
    ]);
    await picker.getByRole("button", { name: "❤️" }).click();
    const reactions = reply.getByTestId("reactions");
    await expect(reactions).toHaveAccessibleName("Reactions: ❤️ You");
    await settled(page);
    expect(gateway.requests.length).toBe(before);
    await shot(page, "your-reaction");

    // Any emoji, from the right-click menu, replaces it.
    await reply.getByText("Coffee it is.").click({ button: "right" });
    await expect(
      page.getByRole("menu").getByRole("button", { name: "❤️" })
    ).toHaveAttribute("aria-pressed", "true");
    await shot(page, "menu");
    await page
      .getByRole("menu")
      .getByRole("button", { name: "Any emoji" })
      .click();
    await shot(page, "any-emoji");
    await page.getByRole("textbox", { name: "Any emoji" }).focus();
    await page.keyboard.insertText("🦦");
    await expect(reactions).toHaveAccessibleName("Reactions: 🦦 You");

    // It's kept, and the bot reads it in its next turn without having woken for it.
    const { page: reopened } = await restart();
    await row(reopened, BOT).click();
    const kept = message(reopened, "Coffee it is.");
    await expect(kept.getByTestId("reactions")).toHaveAccessibleName(
      "Reactions: 🦦 You"
    );
    expect(gateway.requests.length).toBe(before);
    await send(reopened, "Coffee");
    await expect(
      reopened.getByTestId("timeline").getByText("Coffee it is.")
    ).toHaveCount(2);
    expect(JSON.stringify(gateway.requests.at(-1))).toContain(
      '[Sam reacted 🦦 to your message \\"Coffee it is.\\"]'
    );

    // Choosing yours again takes it off.
    await settled(reopened);
    await kept.getByTestId("reactions").click();
    await reopened
      .getByRole("group", { name: "React" })
      .getByRole("button", { name: "🦦" })
      .click();
    await expect(kept.getByTestId("reactions")).toHaveCount(0);
  } finally {
    await close();
  }
});

test("in a group, a bot reacts to a teammate's joke instead of replying", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Researcher" })
      .click();
    await expect(row(page, "Researcher")).toContainText("What should I start");
    const { bots } = await invoke<Snapshot>(page, "bootstrap");
    const ids = [BOT, "Researcher"].map(
      (name) => bots.find((bot) => bot.name === name)?.id
    );
    await invoke(page, "createGroup", ids, "Launch");
    await row(page, "Launch").click();
    await settled(page);

    const before = gateway.requests.length;
    await send(page, "cheer on the Researcher");
    const joke = message(page, "@Researcher that otter joke made my day");
    await expect(joke.getByTestId("reactions")).toHaveAccessibleName(
      "Reactions: 😂 Researcher"
    );
    await settled(page);
    // The Chief of Staff's turn, then the Researcher's: one call each, and no reply from it.
    expect(gateway.requests.length - before).toBe(2);
    await expect(
      page.getByTestId("timeline").getByTestId("message")
    ).toHaveCount(2);

    // Yours stacks with the bot's, newest on top.
    await joke.hover();
    await joke.getByRole("button", { name: "React", exact: true }).click();
    await page
      .getByRole("group", { name: "React" })
      .getByRole("button", { name: "‼️" })
      .click();
    await expect(joke.getByTestId("reactions")).toHaveAccessibleName(
      "Reactions: 😂 Researcher, ‼️ You"
    );
    for (const textSize of [0.86, 1, 1.38]) {
      // biome-ignore lint/performance/noAwaitInLoops: one size at a time.
      await invoke(page, "saveSettings", { textSize });
      await shot(page, `group-${textSize}`);
    }
  } finally {
    await close();
  }
});
