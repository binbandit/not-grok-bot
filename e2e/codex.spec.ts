import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp } from "./helpers";

// The ChatGPT engine end to end, against e2e/fake-codex: a stand-in for `codex
// app-server` that signs in without an account and follows a small script.

const SIGNED_IN = /Signed in · sam@example\.com · plus/u;
const AUTH_URL = /^https:\/\/auth\.openai\.com\/oauth\/authorize\?state=/u;
const SHELL_OFF = /^shell_tool = false$/mu;
const INSTRUCTIONS = /do, and how\?$/u;
const THOUGHT_FOR = /^Thought for (?:a moment|\d+s)$/u;

type Logged = { method: string; params: Record<string, unknown> };

/** Every request the app sent the fake Codex, oldest first. */
function requestsTo(codexHome: string): Logged[] {
  const log = join(codexHome, "requests.jsonl");
  return existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Logged)
    : [];
}

/** The main process's globals, with the pages it was asked to open. */
type MainGlobals = typeof globalThis & { openedPages?: string[] };

/** Catches the pages the app opens in the browser instead of opening them. */
async function catchOpenedPages(app: ElectronApplication) {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as MainGlobals).openedPages = opened;
    shell.openExternal = (url) => {
      opened.push(url);
      return Promise.resolve();
    };
  });
  return () =>
    app.evaluate(() => (globalThis as MainGlobals).openedPages ?? []);
}

test("a bot thinks with a ChatGPT plan through Codex", async () => {
  const { app, page, dataDir, restart, close } = await launchApp({
    // The fake comes first on PATH, and NGB_KEEP_PATH stops the app swapping in
    // the login shell's PATH, where a real `codex` may come first.
    env: {
      PATH: [join(import.meta.dirname, "fake-codex"), process.env.PATH].join(
        delimiter
      ),
      NGB_KEEP_PATH: "1",
    },
  });
  const codexHome = join(dataDir, "Codex");
  try {
    const openedPages = await catchOpenedPages(app);

    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByPlaceholder("Your name").fill("Sam");
    await page.getByRole("button", { name: "ChatGPT", exact: true }).click();
    await page.getByRole("button", { name: "Sign in with ChatGPT" }).click();
    await expect(page.getByText(SIGNED_IN)).toBeVisible();
    expect(await openedPages()).toEqual([expect.stringMatching(AUTH_URL)]);
    // Codex's hidden models stay out of the list.
    const model = page.getByRole("combobox", { name: "Model" });
    await expect(model.locator("option")).toHaveText([
      "Codex's default",
      "GPT Fake (default)",
      "GPT Fake Mini",
    ]);
    await model.selectOption("gpt-fake-mini");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Start Chat" }).click();
    const timeline = page.getByTestId("timeline");
    await expect(
      timeline.getByText("Hi! What should I start on?")
    ).toBeVisible();

    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("button", { name: "Instructions" }).click();
    await page
      .getByPlaceholder(INSTRUCTIONS)
      .fill("Keep notes in the notes folder.");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    // A dynamic tool call goes through the bot's own write_file.
    await page.getByTestId("composer").fill("Save a note for me");
    await page.getByTestId("composer").press("Enter");
    await expect(
      timeline.getByText("Saved notes/todo.txt", { exact: true })
    ).toBeVisible();
    await expect(
      timeline.getByText("Tool said: Saved notes/todo.txt (13 bytes).")
    ).toBeVisible();
    expect(
      readFileSync(join(dataDir, "Computer", "notes", "todo.txt"), "utf8")
    ).toBe("Buy oat milk\n");
    // Its reasoning summary shows as thoughts, one paragraph per part.
    await timeline.getByRole("button", { name: THOUGHT_FOR }).click();
    await expect(timeline.locator("strong")).toHaveText([
      "Saving the note",
      "Picking a place",
    ]);
    expect(
      requestsTo(codexHome).findLast(({ method }) => method === "turn/start")
        ?.params
    ).toMatchObject({ summary: "auto" });

    // After ask_user the bot waits for the human: Codex is cut off before it says more.
    await page.getByTestId("composer").fill("Pick a drink for me");
    await page.getByTestId("composer").press("Enter");
    await expect(timeline.getByText("Which one?")).toBeVisible();
    await expect
      .poll(() =>
        requestsTo(codexHome).some(({ method }) => method === "turn/interrupt")
      )
      .toBe(true);
    await expect(timeline.locator("[data-item-id]").last()).toContainText(
      "Which one?"
    );
    await expect(timeline.getByText("Tea, probably.")).toHaveCount(0);
    await timeline.getByRole("button", { name: "Coffee" }).click();
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();

    // Codex is set up to act only through the app's tools, as this bot.
    const threadStart = requestsTo(codexHome).findLast(
      ({ method }) => method === "thread/start"
    )?.params;
    expect(threadStart).toMatchObject({
      model: "gpt-fake-mini",
      cwd: join(dataDir, "Computer"),
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      baseInstructions: expect.stringContaining(
        "Keep notes in the notes folder."
      ),
      dynamicTools: expect.arrayContaining([
        expect.objectContaining({ name: "write_file" }),
        expect.objectContaining({ name: "run_command" }),
      ]),
    });
    expect(readFileSync(join(codexHome, "config.toml"), "utf8")).toMatch(
      SHELL_OFF
    );

    // Codex remembers the sign-in across a restart.
    const reopened = await restart();
    await reopened.page.getByRole("button", { name: "Settings" }).click();
    await reopened.page.getByRole("button", { name: "Models" }).click();
    await expect(reopened.page.getByText(SIGNED_IN)).toBeVisible();
  } finally {
    await close();
  }
});
