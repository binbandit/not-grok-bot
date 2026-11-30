import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Bots' commands run with the human's own shell environment. A stand-in login
// shell (NGB_LOGIN_SHELL) plays the human's, so the human's real one is never read.

const GREETING = "hello from the login shell";
/** Built from parts, so it never looks like a real credential to a scanner. */
const SECRET = ["e2e", "shell", "secret", "7Qx4"].join("-");
const PLACEHOLDER = "{{secret:NGB_E2E_API_TOKEN}}";
const ALWAYS_ALLOW = /Always allow/u;

/** A login shell that prints on startup, like many do, exports what a .zshrc would, then runs its command. */
function standInShell(folder: string) {
  const path = join(folder, "login-shell");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      'echo "Welcome back!"',
      `export NGB_E2E_GREETING='${GREETING}'`,
      `export NGB_E2E_API_TOKEN='${SECRET}'`,
      'for arg; do command="$arg"; done',
      'exec /bin/sh -c "$command"',
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  return path;
}

type Bridge = {
  ngb: { invoke: (method: string, ...args: unknown[]) => Promise<unknown> };
};

const SCREENSHOTS = process.env.NGB_SCREENSHOTS;

/** With NGB_SCREENSHOTS set, saves the window in light and dark. */
const shot = async (page: Page, name: string) => {
  if (!SCREENSHOTS) {
    return;
  }
  const save = async (colorScheme: "light" | "dark") => {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: join(SCREENSHOTS, `${name}-${colorScheme}.png`),
    });
  };
  await save("light");
  await save("dark");
  await page.emulateMedia({ colorScheme: null });
};

test("a bot's command gets what the human's shell exports, with its secrets masked", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ngb-e2e-shell-"));
  const { page, gateway, dataDir, close } = await launchApp({
    env: { NGB_LOGIN_SHELL: standInShell(folder) },
  });
  try {
    await onboard(page, gateway.url);
    const composer = page.getByTestId("composer");
    await composer.fill("What does my shell say?");
    await composer.press("Enter");

    // printenv prints the environment, so each one asks, and can't be always allowed.
    const timeline = page.getByTestId("timeline");
    const allow = timeline.getByRole("button", { name: "Allow once" });
    const asksOnce = async (name: string) => {
      await expect(timeline.getByText(`printenv ${name}`)).toBeVisible();
      await expect(
        timeline.getByRole("button", { name: ALWAYS_ALLOW })
      ).toHaveCount(0);
    };
    await asksOnce("NGB_E2E_GREETING");
    await allow.click();
    await asksOnce("NGB_E2E_API_TOKEN");
    await shot(page, "shell-env-approval");
    await allow.click();

    // The command had the real values; the model and the chat see the placeholder.
    await expect(timeline.getByText(GREETING)).toBeVisible();
    await expect(timeline.getByText(PLACEHOLDER)).toBeVisible();
    await shot(page, "shell-env-reply");
    const sent = JSON.stringify(gateway.requests.at(-1));
    expect(sent).toContain(GREETING);
    expect(sent).toContain(PLACEHOLDER);

    // Nor does it reach the computer view, the store or the log.
    const terminal = JSON.stringify(
      await page.evaluate(() =>
        (globalThis as unknown as Bridge).ngb.invoke("terminalLog")
      )
    );
    expect(terminal).toContain(PLACEHOLDER);
    const kept = ["not-grok-bot.db", "not-grok-bot.db-wal", "logs/main.log"]
      .map((name) => join(dataDir, name))
      .filter((path) => existsSync(path))
      .map((path) => readFileSync(path, "latin1"));
    const shown = await page.content();
    for (const surface of [sent, shown, terminal, ...kept]) {
      expect(surface).not.toContain(SECRET);
    }
  } finally {
    await close();
    rmSync(folder, { recursive: true, force: true });
  }
});
