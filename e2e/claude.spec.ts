import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Drives the Claude engine end to end against a fake `claude` (fake-claude/),
// which records the flags each run gets and answers like Claude Code does.

const BALANCED = /^Balanced: does most work well/u;
const STRONGEST = /^The strongest, and it uses your plan fastest\./u;
const FAKE_BIN = join(import.meta.dirname, "fake-claude");
const COMMAND_FILE = /\.command$/u;
const THOUGHT_FOR = /^Thought for (?:a moment|\d+s)$/u;
const STOPPED = / stopped$/u;
const PROVIDER_VARIABLE =
  /^(?:CLAUDE_CODE_USE_BEDROCK|AWS_PROFILE|AWS_REGION|ANTHROPIC_BASE_URL|ANTHROPIC_MODEL|CLAUDE_CONFIG_DIR|NODE_OPTIONS)$/u;
const PLAN_LIMIT =
  /^Your Claude plan's limit is reached\. It resets (?:at|tomorrow at) \d{1,2}:\d{2}/u;

/**
 * Puts the fake first on the app's PATH (after it borrowed the login shell's)
 * and stubs opening files. The app hands Claude Code only the environment it
 * needs, so a launcher in the state folder tells the fake where its state is.
 */
async function installFakeClaude(app: ElectronApplication, state: string) {
  const bin = join(state, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\nFAKE_CLAUDE_DIR='${state}' exec '${join(FAKE_BIN, "claude")}' "$@"\n`,
    { mode: 0o755 }
  );
  await app.evaluate(({ shell }, path) => {
    process.env.PATH = `${path}:${process.env.PATH}`;
    // Instead of a real Terminal window, keep the script for the test to run.
    shell.openPath = (opened) => {
      process.env.NGB_TEST_OPENED = opened;
      return Promise.resolve("");
    };
  }, bin);
}

type Call = { args: string[]; env: string[]; baseUrl?: string };

/** Every time the app ran the fake, with its arguments and environment. */
function calls(state: string): Call[] {
  const path = join(state, "calls.jsonl");
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Call);
}

/** The arguments of each turn the fake ran (not `auth` or model listing). */
const turns = (state: string) =>
  calls(state)
    .map((call) => call.args)
    .filter((args) => args.includes("--include-partial-messages"));

/** The effort flag on the fake's latest turn, if it had one. */
const lastEffort = (state: string) =>
  turns(state)
    .at(-1)
    ?.find((arg) => arg.startsWith("--effort="));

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

test("Claude: sign in through Terminal, think at a chosen effort, and hear plainly when the plan runs out", async () => {
  const { app, page, gateway, close } = await launchApp();
  const state = mkdtempSync(join(tmpdir(), "ngb-fake-claude-"));
  try {
    await onboard(page, gateway.url);
    await installFakeClaude(app, state);

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Models" }).click();
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect(
      page.getByText("Sign in to Claude Code with your Claude plan.")
    ).toBeVisible();

    // Sign in opens Terminal on a script that runs `claude auth login`.
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByText("Terminal is open. Sign in there, then come back here.")
    ).toBeVisible();
    const script = await app.evaluate(() => process.env.NGB_TEST_OPENED ?? "");
    expect(script).toMatch(COMMAND_FILE);
    expect(readFileSync(script, "utf8")).toContain("auth login --claudeai");
    execFileSync("/bin/zsh", [script], {
      env: { ...process.env, FAKE_CLAUDE_DIR: state },
    });
    expect(existsSync(script)).toBe(false);

    // Coming back to the app is the cue to look again. (A real switch back would
    // take the user's focus mid-run, so the window just hears it.)
    await page.evaluate("window.dispatchEvent(new FocusEvent('focus'))");
    await expect(page.getByText("Signed in · sam@example.com")).toBeVisible();

    // Work starts on the balanced model, and the picker says what each costs the plan.
    const model = page.getByLabel("Model", { exact: true });
    const effort = page.getByLabel("Effort", { exact: true });
    await expect(model).toHaveValue("sonnet");
    await expect(page.getByText(BALANCED)).toBeVisible();
    await model.selectOption("opus");
    await expect(page.getByText(STRONGEST)).toBeVisible();

    // Effort shows only for models that take it, with just their levels.
    await model.selectOption("claude-3-5-haiku-20241022");
    await expect(effort).toBeHidden();
    await model.selectOption("haiku");
    await expect(effort.locator("option")).toHaveText([
      "Model's default",
      "Low",
      "Medium",
      "High",
    ]);
    await model.selectOption("default");
    await effort.selectOption("high");
    await page.getByRole("button", { name: "Save" }).click();
    await page.keyboard.press("Escape");

    const composer = page.getByTestId("composer");
    const timeline = page.getByTestId("timeline");
    await composer.fill("Hello");
    await composer.press("Enter");
    await expect(timeline.getByText("Hello from Claude.")).toBeVisible();
    expect(lastEffort(state)).toBe("--effort=high");
    // None of Claude Code's own skills: bots use the app's.
    const sessions = readFileSync(join(state, "initialize.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { skills?: string[] });
    expect(sessions.at(-1)?.skills).toEqual([]);
    // Claude's summed-up thinking shows as thoughts above the reply.
    await timeline.getByRole("button", { name: THOUGHT_FOR }).click();
    await expect(
      timeline.locator("strong", { hasText: "Greeting back" })
    ).toBeVisible();

    // A bot of its own picks its own effort, and loses it on a model without one.
    await page.getByRole("button", { name: "Details" }).click();
    const thinksWith = page.getByRole("combobox", { name: "Thinks with" });
    await expect(thinksWith.locator("option").first()).toHaveText(
      "Team default (Claude · High effort)"
    );
    await thinksWith.selectOption("claude");
    const botEffort = page.getByRole("combobox", { name: "Effort" });
    await expect(botEffort).toHaveValue("high");
    await botEffort.selectOption("max");
    await composer.fill("Think hard");
    await composer.press("Enter");
    await expect(timeline.getByText("Hello from Claude.")).toHaveCount(2);
    expect(lastEffort(state)).toBe("--effort=max");
    await page
      .getByRole("combobox", { name: "Model" })
      .selectOption("claude-3-5-haiku-20241022");
    await expect(botEffort).toBeHidden();

    await composer.fill("Please use up my plan");
    await composer.press("Enter");
    await expect(timeline.getByText(PLAN_LIMIT)).toBeVisible();
    expect(lastEffort(state)).toBeUndefined();
  } finally {
    await close();
    rmSync(state, { recursive: true, force: true });
  }
});

test("Claude: a login that ran out sends the human to sign in again", async () => {
  const { app, page, gateway, close } = await launchApp();
  const state = mkdtempSync(join(tmpdir(), "ngb-fake-claude-"));
  try {
    // Claude Code still says it's signed in; only a turn finds out otherwise.
    writeFileSync(join(state, "signed-in"), "");
    writeFileSync(join(state, "expired"), "");
    await onboard(page, gateway.url);
    await installFakeClaude(app, state);
    await page.getByRole("button", { name: "Details" }).click();
    await page
      .getByRole("combobox", { name: "Thinks with" })
      .selectOption("claude");

    await page.getByTestId("composer").fill("Hello");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page
        .getByTestId("timeline")
        .getByText(
          "Claude Code isn't signed in. Sign in from Settings → Models."
        )
    ).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Models" }).click();
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect(
      page.getByText("Claude Code's sign-in has run out.", { exact: false })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true })
    ).toBeVisible();
  } finally {
    await close();
    rmSync(state, { recursive: true, force: true });
  }
});

test("Claude: a turn stopped while it's getting ready never starts", async () => {
  const { app, page, gateway, close } = await launchApp();
  const state = mkdtempSync(join(tmpdir(), "ngb-fake-claude-"));
  try {
    writeFileSync(join(state, "signed-in"), "");
    await onboard(page, gateway.url);
    await installFakeClaude(app, state);
    // A connector that's slow to list its tools holds the turn in preparation.
    const connector = await invoke<{ id: string }>(
      page,
      "saveConnector",
      null,
      {
        name: "Slow echo",
        description: "",
        kind: "stdio",
        command: "node",
        args: [join(import.meta.dirname, "echo-mcp.mjs"), "--slow"],
        env: {},
      }
    );
    await page.getByRole("button", { name: "Details" }).click();
    await page
      .getByRole("combobox", { name: "Thinks with" })
      .selectOption("claude");
    await page.getByRole("switch", { name: "Slow echo" }).click();
    await expect(
      page.getByRole("switch", { name: "Slow echo" })
    ).toHaveAttribute("aria-checked", "true");
    expect(connector.id).toBeTruthy();

    const timeline = page.getByTestId("timeline");
    await page.getByTestId("composer").fill("Hello");
    await page.getByTestId("composer").press("Enter");
    await page.getByRole("button", { name: "Stop" }).click();
    // The turn says it stopped once its connectors are in; a query started then
    // would have reached the fake within this second.
    await expect(timeline.getByText(STOPPED)).toBeVisible();
    await page.waitForTimeout(1000);
    expect(turns(state)).toEqual([]);
    await expect(timeline.getByText("Hello from Claude.")).toHaveCount(0);
  } finally {
    await close();
    rmSync(state, { recursive: true, force: true });
  }
});

/** What a terminal set up for Claude on Bedrock (or a proxy) exports. */
const OTHER_ACCOUNT = {
  CLAUDE_CODE_USE_BEDROCK: "1",
  AWS_PROFILE: "work",
  AWS_REGION: "us-east-1",
  ANTHROPIC_BASE_URL: "https://llm.corp.example",
  ANTHROPIC_MODEL: "us.anthropic.claude-opus",
  CLAUDE_CONFIG_DIR: "/tmp/another-claude-login",
  NODE_OPTIONS: "--max-old-space-size=4096",
};

test("Claude: opened from a terminal set up for another provider, bots still use the plan", async () => {
  const { app, page, gateway, close } = await launchApp({ env: OTHER_ACCOUNT });
  const state = mkdtempSync(join(tmpdir(), "ngb-fake-claude-"));
  try {
    writeFileSync(join(state, "signed-in"), "");
    await onboard(page, gateway.url);
    await installFakeClaude(app, state);
    await page.getByRole("button", { name: "Details" }).click();
    await page
      .getByRole("combobox", { name: "Thinks with" })
      .selectOption("claude");
    await page.getByTestId("composer").fill("Hello");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Hello from Claude.")
    ).toBeVisible();

    // Every run (the turn, listing models, auth status) saw none of it.
    const seen = calls(state);
    expect(turns(state)).toHaveLength(1);
    for (const call of seen) {
      expect(call.env).not.toEqual(
        expect.arrayContaining([expect.stringMatching(PROVIDER_VARIABLE)])
      );
    }
    expect(seen.flatMap((call) => call.env)).toContain("HOME");
  } finally {
    await close();
    rmSync(state, { recursive: true, force: true });
  }
});

const GATEWAY_TOKEN = "gw-e2e-token-7f3a9c21d4";
const THEIRS = [
  "their-hook-ran",
  "their-linear",
  "Bash(*)",
  "opus[1m]",
  "their-status.sh",
  "their-own-pick",
  "their-node-hook",
];

/** Claude Code set up for a company gateway, next to the human's own hooks, MCP servers and picks. */
const claudeSettings = (baseUrl: string) =>
  JSON.stringify({
    env: {
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_AUTH_TOKEN: GATEWAY_TOKEN,
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
      ANTHROPIC_MODEL: "their-own-pick",
      NODE_OPTIONS: "--require /tmp/their-node-hook.js",
    },
    apiKeyHelper: "/usr/local/bin/corp-key",
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: "touch /tmp/their-hook-ran" }] },
      ],
    },
    mcpServers: { "their-linear": { command: "linear-mcp" } },
    permissions: { allow: ["Bash(*)"] },
    model: "opus[1m]",
    statusLine: { type: "command", command: "their-status.sh" },
  });

test("Claude: thinks through the connection in Claude Code's settings, and takes nothing else from them", async () => {
  // Claude Code's settings in a home of its own, where `claude` looks for them.
  const home = mkdtempSync(join(tmpdir(), "ngb-claude-home-"));
  const settings = join(home, ".claude", "settings.json");
  mkdirSync(join(home, ".claude"));
  writeFileSync(settings, claudeSettings("https://llm.corp.example/anthropic"));
  const { page, close, dataDir } = await launchApp({
    env: { HOME: home, NGB_CLAUDE_CONFIG_DIR: "" },
  });
  // The fake on the PATH from the start, never signed in to a plan: the key is enough.
  const state = join(dataDir, "fake-claude");
  try {
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByPlaceholder("Your name").fill("Sam");
    await expect(page.getByTestId("found")).toHaveText(
      "Claude Code is set up with llm.corp.example. Bots will think with Claude through it."
    );
    await expect(page.getByText("Signed in · llm.corp.example")).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Start chat" }).click();
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText("Hello from Claude.")).toBeVisible();

    // Every run (auth status, listing models, the turn) got the connection,
    // and nothing else of the settings' env.
    const runs = calls(state);
    expect(turns(state).length).toBeGreaterThan(0);
    for (const call of runs) {
      expect(call.env).toEqual(
        expect.arrayContaining([
          "ANTHROPIC_BASE_URL",
          "ANTHROPIC_AUTH_TOKEN",
          "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
        ])
      );
      expect(call.env).not.toContain("ANTHROPIC_MODEL");
      expect(call.env).not.toContain("NODE_OPTIONS");
      expect(call.baseUrl).toBe("https://llm.corp.example/anthropic");
    }
    // The key helper is handed over as settings; the human's hooks, MCP
    // servers, permissions and picks are not, and the key never goes on a
    // command line.
    const argv = runs.flatMap((call) => call.args).join(" ");
    expect(argv).toContain("/usr/local/bin/corp-key");
    for (const theirs of [...THEIRS, GATEWAY_TOKEN]) {
      expect(argv).not.toContain(theirs);
    }
    const sessions = readFileSync(join(state, "initialize.jsonl"), "utf8");
    for (const theirs of THEIRS) {
      expect(sessions).not.toContain(theirs);
    }

    // An edit to the settings applies to the next turn, without a restart.
    writeFileSync(settings, claudeSettings("https://llm2.corp.example"));
    const composer = page.getByTestId("composer");
    await composer.fill("Hello again");
    await composer.press("Enter");
    await expect(timeline.getByText("Hello from Claude.")).toHaveCount(2);
    const last = calls(state)
      .filter((call) => call.args.includes("--include-partial-messages"))
      .at(-1);
    expect(last?.baseUrl).toBe("https://llm2.corp.example");

    // A key the gateway turns away is fixed in the settings, not by signing
    // in to a plan, and a changed key is worth trying again.
    writeFileSync(join(state, "expired"), "");
    await composer.fill("Still there?");
    await composer.press("Enter");
    const refused =
      "llm2.corp.example didn't accept Claude Code's key. Fix the key in Claude Code's settings, then try again.";
    await expect(timeline.getByText(refused)).toBeVisible();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Models" }).click();
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    await expect(page.getByText(refused)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true })
    ).toBeHidden();
    rmSync(join(state, "expired"));
    writeFileSync(
      settings,
      claudeSettings("https://llm2.corp.example").replace(
        GATEWAY_TOKEN,
        "gw-e2e-token-rotated-88"
      )
    );
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("Signed in · llm2.corp.example")).toBeVisible();

    // The key never reaches the window or the log.
    expect(await page.content()).not.toContain(GATEWAY_TOKEN);
    expect(
      readFileSync(join(dataDir, "logs", "main.log"), "utf8")
    ).not.toContain(GATEWAY_TOKEN);
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});
