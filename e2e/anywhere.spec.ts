import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import { row, send } from "./project-helpers";

// Drives the real `ngb` command (the built launcher, on Electron as Node)
// against the real app, as a terminal, a script or another agent would.

const NGB = join(import.meta.dirname, "..", "out", "cli", "ngb");
const BOT = "Chief of Staff";
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
const BOT_WORKING = /Chief of Staff\s+working/u;

type Ran = { code: number; stdout: string; stderr: string };

/** Runs a shell line with `$NGB` set, the way a terminal would (pipes included). */
function sh(line: string, env: Record<string, string>): Promise<Ran> {
  return new Promise((done) => {
    execFile(
      "/bin/sh",
      ["-c", line],
      // CI and NGB_FROM would change where messages say they're from.
      { env: { ...process.env, CI: "", NGB_FROM: "", NGB, ...env } },
      (error, stdout, stderr) =>
        done({
          code: typeof error?.code === "number" ? error.code : 0,
          stdout,
          stderr,
        })
    );
  });
}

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

test("ngb asks, tells and reads a bot's chat from the terminal", async () => {
  const { page, gateway, dataDir, close } = await launchApp();
  const env = { NGB_DATA_DIR: dataDir };
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");

    const bots = await sh('"$NGB" bots', env);
    expect(bots).toMatchObject({ code: 0, stderr: "" });
    expect(bots.stdout).toContain(BOT);
    expect(bots.stdout).toContain("Runs your week");

    // Any case works, and the reply comes back on stdout.
    const asked = await sh('"$NGB" ask "chief of staff" Plan the week', env);
    expect(asked.code).toBe(0);
    expect(asked.stdout).toContain("## Plan\n- **Ship** the beta");
    await expect(timeline.getByText("Plan the week")).toBeVisible();
    await expect(timeline.getByText("from the terminal")).toBeVisible();
    await expect(timeline.getByText("Ship")).toBeVisible();

    // Piped output rides along under the question.
    const piped = await sh(
      `printf 'FAIL sum.test.ts\\n  Expected: 2\\n  Received: 3\\n' | "$NGB" ask "${BOT}" "why does this fail?"`,
      env
    );
    expect(piped).toMatchObject({
      code: 0,
      stdout: "It expected 2 and got 3.\n",
    });
    await expect(timeline.getByText("Received: 3")).toBeVisible();
    await shot(page, "ngb-chat");

    const chat = await sh(`"$NGB" chat "${BOT}" -n 4`, env);
    expect(chat.code).toBe(0);
    expect(chat.stdout).toContain("Sam · from the terminal");
    expect(chat.stdout).toContain("why does this fail?");
    expect(chat.stdout).toContain("It expected 2 and got 3.");

    // tell doesn't wait; status shows the bot at work.
    const told = await sh(
      `"$NGB" tell "${BOT}" --from nightly "Take your time with this"`,
      env
    );
    expect(told).toMatchObject({ code: 0, stdout: `Sent to ${BOT}.\n` });
    await expect(timeline.getByText("from nightly")).toBeVisible();
    await expect(timeline.getByText("Working on it")).toBeVisible();
    const status = await sh('"$NGB" status', env);
    expect(status.stdout).toMatch(BOT_WORKING);

    // A bot still busy when the wait runs out keeps going; ask says so and exits like timeout(1).
    const late = await sh(`"$NGB" ask "${BOT}" --timeout 1s "Coffee?"`, env);
    expect(late.code).toBe(124);
    expect(late.stderr).toContain(`${BOT} is still working on it.`);
    expect(late.stderr).toContain(`ngb chat "${BOT}"`);

    const unknown = await sh('"$NGB" ask Nobody hello', env);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain(
      `There's no bot called "Nobody". Your bots: "${BOT}".`
    );

    const spaced = await sh('"$NGB" ask Chief of Staff hello', env);
    expect(spaced.stderr).toContain(
      `Did you mean "${BOT}"? Quote names that have spaces.`
    );

    const usage = await sh(`"$NGB" tell "${BOT}" < /dev/null`, env);
    expect(usage.code).toBe(2);
    expect(usage.stderr).toContain("Say what to send");
  } finally {
    await close();
  }

  // With the app closed there's nothing to talk to.
  const closed = await sh('"$NGB" bots', { NGB_DATA_DIR: dataDir });
  expect(closed).toMatchObject({
    code: 1,
    stderr: "ngb: Not Grok Bot isn't running. Open it, then try again.\n",
  });
});

test("each ngb ask gets its own answer, and only that answer stays quiet", async () => {
  const { page, gateway, dataDir, close } = await launchApp();
  const env = { NGB_DATA_DIR: dataDir };
  const chat = async () => (await sh(`"$NGB" chat "${BOT}" -n 6`, env)).stdout;
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Researcher" })
      .click();
    await expect(row(page, "Researcher")).toContainText("What should I start");

    // The human asks for something in the app, then looks at another chat while it's worked on.
    const release = gateway.pause("Mull it over");
    await row(page, BOT).click();
    await send(page, "Mull it over");
    await row(page, "Researcher").click();

    // Two callers ask while the bot is busy, one after the other.
    const plan = sh(`"$NGB" ask "${BOT}" Plan the week`, env);
    await expect.poll(chat).toContain("Plan the week");
    const coffee = sh(`"$NGB" ask "${BOT}" "Coffee?"`, env);
    await expect.poll(chat).toContain("Coffee?");
    release();

    // Each gets the answer to what it asked, not one turn's answer to both.
    const [planned, poured] = await Promise.all([plan, coffee]);
    expect(planned.code).toBe(0);
    expect(planned.stdout).toContain("## Plan");
    expect(planned.stdout).not.toContain("Coffee");
    expect(poured).toMatchObject({ code: 0, stdout: "Coffee it is.\n" });
    // The reply the human asked for in the app still flags the chat.
    await expect(row(page, BOT).locator(".bg-link")).toHaveCount(1);
    await shot(page, "ngb-ask-unread");

    // A reply a caller is reading doesn't.
    await row(page, BOT).click();
    await row(page, "Researcher").click();
    await expect(row(page, BOT).locator(".bg-link")).toHaveCount(0);
    expect(await sh(`"$NGB" ask "${BOT}" "Coffee?"`, env)).toMatchObject({
      code: 0,
      stdout: "Coffee it is.\n",
    });
    await expect(row(page, BOT)).toContainText("Coffee it is.");
    await expect(row(page, BOT).locator(".bg-link")).toHaveCount(0);
  } finally {
    await close();
  }
});

test("agents reach the team over MCP with ngb mcp", async () => {
  const { page, gateway, dataDir, close } = await launchApp();
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  try {
    await onboard(page, gateway.url);
    await client.connect(
      new StdioClientTransport({
        command: NGB,
        args: ["mcp"],
        env: { PATH: process.env.PATH ?? "", NGB_DATA_DIR: dataDir },
      })
    );
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "ask_bot",
      "list_bots",
      "read_chat",
      "tell_bot",
    ]);

    const listed = await client.callTool({ name: "list_bots", arguments: {} });
    expect(JSON.stringify(listed.content)).toContain("Runs your week");

    const asked = await client.callTool({
      name: "ask_bot",
      arguments: { bot: "chief of staff", message: "Coffee or tea?" },
    });
    expect(asked.isError).toBeFalsy();
    expect(asked.content).toEqual([{ type: "text", text: "Coffee it is." }]);
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText("from Claude Code")).toBeVisible();
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();

    const chat = await client.callTool({
      name: "read_chat",
      arguments: { bot: BOT, limit: 2 },
    });
    expect(JSON.stringify(chat.content)).toContain("Sam · from Claude Code");

    const missing = await client.callTool({
      name: "tell_bot",
      arguments: { bot: "Nobody", message: "hi" },
    });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing.content)).toContain(
      `There's no bot called \\"Nobody\\"`
    );
  } finally {
    await client.close();
    await close();
  }
});

test("Settings → Developer installs the ngb command", async () => {
  const binDir = mkdtempSync(join(tmpdir(), "ngb-bin-"));
  const { page, gateway, dataDir, close } = await launchApp({
    env: { NGB_BIN_DIR: binDir },
  });
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Developer" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("The ngb command")).toBeVisible();
    await expect(
      dialog.getByText("npm test 2>&1 | ", { exact: false })
    ).toContainText(`ask "${BOT}" "why does this fail?"`);
    await shot(page, "developer-tab");

    await dialog.getByRole("button", { name: "Install" }).click();
    const link = join(binDir, "ngb");
    await expect(
      dialog.getByText(`Linked at ${link}`, { exact: false })
    ).toBeVisible();
    expect(readlinkSync(link)).toBe(NGB);
    // The test's bin folder isn't on the PATH, so the tab says how to add it.
    await expect(
      dialog.getByText("Its folder isn't on your PATH yet")
    ).toBeVisible();
    await shot(page, "developer-installed");

    // The link works from anywhere: the launcher finds the app through it.
    const bots = await sh(`"${link}" bots`, { NGB_DATA_DIR: dataDir });
    expect(bots.stdout).toContain(BOT);

    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(dialog.getByRole("button", { name: "Install" })).toBeVisible();
    expect(existsSync(link)).toBe(false);
  } finally {
    await close();
    rmSync(binDir, { recursive: true, force: true });
  }
});
