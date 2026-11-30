import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { _electron as electron, expect } from "@playwright/test";
import { startMockGateway } from "./mock-gateway";

const MODEL_FIELD = /gpt-5.4-mini/u;
/**
 * Onboarding looks for Claude Code, Codex and Copilot CLI, so the fakes come
 * first on PATH (signed out until a test signs them in) and the real ones on
 * this Mac never start. NGB_KEEP_PATH keeps the login shell's PATH from
 * putting the real ones back in front.
 */
const FAKE_APPS = {
  claude: "fake-claude",
  codex: "fake-codex",
  copilot: "fake-copilot",
};

/**
 * A GitHub CLI that's signed out, after any fake gh a test brings, so the real
 * one on this Mac (and the human's GitHub account) never answers a test.
 */
function installSignedOutGh(bin: string) {
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nunset FAKE_GH_STATE\nexec '${join(import.meta.dirname, "fake-gh", "gh")}' "$@"\n`,
    { mode: 0o755 }
  );
}

/**
 * Launchers for the fakes in `bin`. The app hands a plan's CLI only the
 * environment it needs, so a fake's FAKE_* settings ride in its launcher.
 */
function installFakeApps(bin: string, settings: Record<string, string>) {
  mkdirSync(bin);
  const exports = Object.entries(settings)
    .map(([name, value]) => `export ${name}='${value}'\n`)
    .join("");
  for (const [name, dir] of Object.entries(FAKE_APPS)) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\n${exports}exec '${join(import.meta.dirname, dir, name)}' "$@"\n`,
      { mode: 0o755 }
    );
  }
}
const CONNECTED = /Connected · replied “ready”/u;

/**
 * Launches the built app with a throwaway profile and home folder, pointed at a
 * scripted gateway. `env` adds to its environment (NGB_HOME picks another home,
 * NGB_SKILLS_HOME a home whose agent tools' skills it finds);
 * `path` puts more folders of fakes on its PATH, after the plan CLIs' (a fake gh, say);
 * `before` puts folders ahead of the plan CLIs' fakes (the token bench's real CLIs);
 * `args` go to Electron (Chromium switches, say).
 */
export async function launchApp({
  env = {},
  path = [],
  before = [],
  args = [],
}: {
  env?: Record<string, string>;
  path?: string[];
  before?: string[];
  args?: string[];
} = {}) {
  const gateway = await startMockGateway();
  const dataDir = mkdtempSync(join(tmpdir(), "ngb-e2e-"));
  // Never the real ~/.config/not-grok-bot. Inside dataDir, so it goes with it.
  const { NGB_HOME: home = join(dataDir, "home") } = env;
  const fakeClaude = join(dataDir, "fake-claude");
  mkdirSync(fakeClaude);
  const fakeBin = join(dataDir, "bin");
  installFakeApps(fakeBin, {
    FAKE_CLAUDE_DIR: fakeClaude,
    ...Object.fromEntries(
      Object.entries(env).filter(([name]) => name.startsWith("FAKE_"))
    ),
  });
  const signedOut = join(dataDir, "bin-signed-out");
  installSignedOutGh(signedOut);
  const start = async () => {
    const app = await electron.launch({
      args: [".", ...args],
      // NGB_BACKGROUND keeps test windows from taking focus away from whoever is using the Mac.
      env: {
        ...process.env,
        PATH: [...before, fakeBin, ...path, signedOut, process.env.PATH].join(
          delimiter
        ),
        NGB_KEEP_PATH: "1",
        NGB_BACKGROUND: "1",
        NGB_HOME: home,
        NGB_SAFE_MODE: "0",
        // Never the human's own Claude Code settings (their gateway and its token).
        NGB_CLAUDE_CONFIG_DIR: join(dataDir, "claude-code"),
        // Nor the skills on this Mac: Settings → Skills looks in an empty home unless a test brings one.
        NGB_SKILLS_HOME: join(dataDir, "skills-home"),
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
    /**
     * Quits and opens the app again on the same profile. `crash` kills it
     * instead, the way a crash or power loss would. `whileClosed` runs in
     * between, to change the profile on disk.
     */
    async restart({
      crash = false,
      whileClosed,
    }: {
      crash?: boolean;
      whileClosed?: () => void;
    } = {}) {
      if (crash) {
        session.app.process().kill("SIGKILL");
      } else {
        await session.app.close();
      }
      whileClosed?.();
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

/**
 * Walks through onboarding with the mock gateway and hires the first
 * ready-made bot. `name: null` keeps the name the app filled in itself.
 */
export async function onboard(
  page: Page,
  gatewayUrl: string,
  { name = "Sam" }: { name?: string | null } = {}
) {
  await page.getByRole("button", { name: "Get started" }).click();
  const field = page.getByPlaceholder("Your name");
  if (name === null) {
    await expect(field).not.toHaveValue("");
  } else {
    await field.fill(name);
  }
  // Onboarding may start on a plan it found on this Mac; these tests use the gateway.
  await page.getByRole("button", { name: "AI gateway", exact: true }).click();
  await page.getByRole("button", { name: "Custom" }).click();
  await page
    .getByPlaceholder("https://your-gateway.example.com/v1")
    .fill(gatewayUrl);
  await page.getByPlaceholder(MODEL_FIELD).fill("mock-model");
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText(CONNECTED)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Start chat" }).click();
  await expect(
    page.getByTestId("timeline").getByText("Hi! What should I start on?")
  ).toBeVisible();
}

/** Picks an item from the app menu, the way a click (or its shortcut) would. */
export async function pickMenu(
  app: ElectronApplication,
  menu: string,
  label: string
) {
  await app.evaluate(
    ({ Menu }, [menuLabel, itemLabel]) => {
      const item = Menu.getApplicationMenu()
        ?.items.find((top) => top.label === menuLabel)
        ?.submenu?.items.find((entry) => entry.label === itemLabel);
      if (!item) {
        throw new Error(`No menu item ${menuLabel} → ${itemLabel}`);
      }
      item.click();
    },
    [menu, label] as const
  );
}
