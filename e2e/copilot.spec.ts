import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Drives the GitHub Copilot engine end to end against e2e/fake-copilot: a
// stand-in for the Copilot CLI that signs in as a fake user and speaks the
// SDK's JSON-RPC, following a small script.

const FAKE_BIN = join(import.meta.dirname, "fake-copilot");
const COMMAND_FILE = /\.command$/u;
const THOUGHT_FOR = /^Thought for (?:a moment|\d+s)$/u;
const STOPPED = / stopped$/u;
const OUT_OF_REQUESTS =
  /^Your GitHub Copilot plan is out of premium requests\. They reset (?:on|tomorrow at) /u;

type Logged = { method: string; params: Record<string, unknown> };
type Launch = { args: string[]; keychainOff: boolean; tokenInEnv: boolean };

const linesOf = <T>(file: string): T[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as T)
    : [];

/** Every request the app sent the fake Copilot, oldest first. */
const requestsTo = (home: string) =>
  linesOf<Logged>(join(home, "requests.jsonl"));

const lastSessionCreate = (home: string) =>
  requestsTo(home).findLast(({ method }) => method === "session.create")
    ?.params;

/** Puts the fake first on the app's PATH (after it borrowed the login shell's) and stubs opening files. */
async function installFakeCopilot(app: ElectronApplication) {
  await app.evaluate(({ shell }, bin) => {
    process.env.PATH = `${bin}:${process.env.PATH}`;
    // Instead of a real Terminal window, keep the script for the test to run.
    shell.openPath = (path) => {
      process.env.NGB_TEST_OPENED = path;
      return Promise.resolve("");
    };
  }, FAKE_BIN);
}

test("GitHub Copilot: sign in through Terminal, think with only the bot's tools, and wait after ask_user", async () => {
  // A token in the environment would sign Copilot in as whoever it belongs to.
  const { app, page, gateway, dataDir, close } = await launchApp({
    env: { GH_TOKEN: "gho_should_not_reach_copilot" },
  });
  const home = join(dataDir, "Copilot");
  try {
    await onboard(page, gateway.url);
    await installFakeCopilot(app);

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Models" }).click();
    await page
      .getByRole("button", { name: "GitHub Copilot", exact: true })
      .click();
    await expect(
      page.getByText("Sign in to GitHub Copilot with your GitHub account.")
    ).toBeVisible();

    // Sign in opens Terminal on a script that runs `copilot login` into the app's own Copilot home.
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByText("Terminal is open. Sign in there, then come back here.")
    ).toBeVisible();
    const script = await app.evaluate(() => process.env.NGB_TEST_OPENED ?? "");
    expect(script).toMatch(COMMAND_FILE);
    const lines = readFileSync(script, "utf8");
    expect(lines).toContain(`export COPILOT_HOME='${home}'`);
    expect(lines).toContain(`'${join(FAKE_BIN, "copilot")}' login`);
    execFileSync("/bin/zsh", [script]);
    expect(existsSync(script)).toBe(false);

    // Coming back to the app is the cue to look again. (A real switch back would
    // take the user's focus mid-run, so the window just hears it.)
    await page.evaluate("window.dispatchEvent(new FocusEvent('focus'))");
    await expect(page.getByText("Signed in · sam-hub")).toBeVisible();

    // Copilot's own Auto stands for the default; models off by policy stay out.
    const model = page.getByLabel("Model", { exact: true });
    await expect(model.locator("option")).toHaveText([
      "Auto",
      "GPT Fake (1×)",
      "Claude Fake (0×)",
    ]);
    const effort = page.getByLabel("Effort", { exact: true });
    await model.selectOption("claude-fake");
    await expect(effort).toBeHidden();
    await model.selectOption("gpt-fake");
    await expect(effort.locator("option")).toHaveText([
      "Model's default (Medium)",
      "Low",
      "Medium",
      "High",
    ]);
    await effort.selectOption("high");
    await page.getByRole("button", { name: "Save" }).click();
    await page.keyboard.press("Escape");

    // The bot's own write_file does the work, and its reasoning shows as thoughts.
    const composer = page.getByTestId("composer");
    const timeline = page.getByTestId("timeline");
    await composer.fill("Save a note for me");
    await composer.press("Enter");
    await expect(
      timeline.getByText("Tool said: Saved notes/todo.txt (13 bytes).")
    ).toBeVisible();
    expect(
      readFileSync(join(dataDir, "Computer", "notes", "todo.txt"), "utf8")
    ).toBe("Buy oat milk\n");
    await timeline.getByRole("button", { name: THOUGHT_FOR }).click();
    await expect(timeline.locator("strong")).toHaveText([
      "Saving the note",
      "Picking a place",
    ]);

    // The session knows only the bot: its instructions, its tools, its folder.
    const created = lastSessionCreate(home);
    expect(created).toMatchObject({
      model: "gpt-fake",
      workingDirectory: join(dataDir, "Computer"),
      inference: { reasoningEffort: "high", reasoningSummary: "detailed" },
      systemMessage: {
        mode: "replace",
        content: expect.stringContaining("You are"),
      },
      agents: { includedBuiltinAgents: [] },
      mcp: { disabledServers: ["github-mcp-server"] },
      skills: { enabled: false },
    });
    const tools = created?.tools as {
      availableTools: string[];
      definitions: { name: string; isTerminal?: boolean }[];
    };
    // No built-in Copilot tool is offered: only the bot's own, by name.
    expect(tools.availableTools).toEqual(
      tools.definitions.map(({ name }) => `custom:${name}`)
    );
    expect(tools.availableTools).toEqual(
      expect.arrayContaining(["custom:write_file", "custom:run_command"])
    );
    // Asking and reacting each end the turn.
    expect(
      tools.definitions.filter((tool) => tool.isTerminal).map((t) => t.name)
    ).toEqual(["ask_user", "react"]);
    expect(
      requestsTo(home).findLast(
        ({ method }) => method === "session.options.update"
      )?.params
    ).toMatchObject({ instructions: { skipCustomInstructions: true } });
    // The runtime runs keychain-free in the app's home, without the token from the environment.
    const launches = linesOf<Launch>(join(home, "launches.jsonl")).filter(
      (launch) => launch.args.includes("--stdio")
    );
    expect(launches.length).toBeGreaterThan(0);
    expect(
      launches.every((launch) => launch.keychainOff && !launch.tokenInEnv)
    ).toBe(true);

    // After ask_user the bot waits for the human: Copilot stops there.
    await composer.fill("Pick a drink for me");
    await composer.press("Enter");
    await expect(timeline.getByText("Which one?")).toBeVisible();
    await expect(timeline.locator("[data-item-id]").last()).toContainText(
      "Which one?"
    );
    await expect(timeline.getByText("Tea, probably.")).toHaveCount(0);
    await timeline.getByRole("button", { name: "Coffee" }).click();
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();

    // The chat keeps one session: later turns carry it on, sending only what's new.
    const sent = requestsTo(home)
      .filter(({ method }) => method === "session.send")
      .map(({ params }) => String(params.prompt));
    expect(
      requestsTo(home).filter(({ method }) => method === "session.create")
    ).toHaveLength(1);
    expect(sent).toHaveLength(3);
    expect(sent.at(-1)).toContain("Coffee");
    expect(sent.at(-1)).not.toContain("Save a note");
  } finally {
    await close();
  }
});

test("GitHub Copilot: Stop ends a turn, and a plan out of premium requests says when they're back", async () => {
  const { app, page, gateway, dataDir, close } = await launchApp();
  const home = join(dataDir, "Copilot");
  try {
    await onboard(page, gateway.url);
    await installFakeCopilot(app);
    // Already signed in to the app's Copilot, the way `copilot login` leaves it.
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "login.json"), JSON.stringify({ login: "sam" }));
    await page.getByRole("button", { name: "Details" }).click();
    await page
      .getByRole("combobox", { name: "Thinks with" })
      .selectOption("copilot");
    await expect(page.getByRole("combobox", { name: "Model" })).toHaveValue("");

    const composer = page.getByTestId("composer");
    const timeline = page.getByTestId("timeline");
    await composer.fill("Take your time");
    await composer.press("Enter");
    await expect(
      timeline.getByText("Thinking about it slowly", { exact: false })
    ).toBeVisible();
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(timeline.getByText(STOPPED)).toBeVisible();
    expect(
      requestsTo(home).some(({ method }) => method === "session.abort")
    ).toBe(true);

    await composer.fill("Spend my requests");
    await composer.press("Enter");
    await expect(timeline.getByText(OUT_OF_REQUESTS)).toBeVisible();
  } finally {
    await close();
  }
});
