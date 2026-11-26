import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Mod code and theme.css that a bot writes are drafts: nothing of them runs or
// shows until the human approves that exact version on a card in chat.

// The page's own globals (e2e compiles without the DOM lib).
declare const document: { body: unknown };
declare const getComputedStyle: (element: unknown) => {
  backgroundColor: string;
};

const INTRO = "Hi! What should I start on?";

async function pickMenu(app: ElectronApplication, menu: string, label: string) {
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

const row = (page: Page, name: string) =>
  page.locator("[data-conversation]").filter({ hasText: name });

async function hireModder(app: ElectronApplication, page: Page) {
  await pickMenu(app, "File", "New Chat");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Modder" })
    .click();
  await expect(row(page, "Modder")).toContainText(INTRO);
}

async function send(page: Page, text: string) {
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("composer").press("Enter");
}

const bodyColor = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

const statusOf = (home: string, folder: string) => {
  const file = join(home, "mods", folder, "status.json");
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as {
        ok: boolean;
        tools: string[];
      })
    : null;
};

test("a mod another bot asks the Modder for waits for the human's OK", async () => {
  const { app, page, gateway, home, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await hireModder(app, page);

    // Chief of Staff hands the Modder the job, the way any bot (or ngb tell) can.
    await row(page, "Chief of Staff").click();
    await send(page, "Ask the Modder for a bell mod");
    await row(page, "Modder").click();
    const timeline = page.getByTestId("timeline");
    const card = page.getByTestId("mod-changes");
    await expect(
      timeline.getByText("Allow Modder to add the Bell mod?")
    ).toBeVisible();
    await expect(card).toContainText("mod.json");
    await expect(card).toContainText("main.js");
    await expect(card).toContainText('ngb.tool({ name: "ring"');

    // Nothing of it is in mods/ yet, so none of its code has run.
    expect(existsSync(join(home, "mods", "bell"))).toBe(false);
    expect(existsSync(join(home, "data", "bell", "ran.txt"))).toBe(false);
    await page.screenshot({
      path: "test-results/mod-drafts-card.png",
      animations: "disabled",
    });

    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect
      .poll(() => existsSync(join(home, "data", "bell", "ran.txt")))
      .toBe(true);
    expect(statusOf(home, "bell")).toMatchObject({
      ok: true,
      tools: ["mod_bell__ring"],
    });
    await expect(timeline.getByText("Tool said: Loaded Bell")).toBeVisible();
  } finally {
    await close();
  }
});

test("while a change waits, the approved version keeps running; Deny drops the draft", async () => {
  const { app, page, gateway, home, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await hireModder(app, page);
    // The human writes the bell mod in their own editor: it loads at once.
    const dir = join(home, "mods", "bell");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "mod.json"),
      '{ "name": "Bell", "description": "Rings." }\n'
    );
    writeFileSync(
      join(dir, "main.js"),
      'export default function setup(ngb) {\n  ngb.tool({ name: "ring", description: "Ring the bell.", run: () => "ding" });\n}\n'
    );
    await expect.poll(() => statusOf(home, "bell")?.ok).toBe(true);
    const live = readFileSync(join(dir, "main.js"), "utf8");

    await send(page, "Make the bell say dong");
    const timeline = page.getByTestId("timeline");
    await expect(
      timeline.getByText("Allow Modder to change the Bell mod?")
    ).toBeVisible();
    const card = page.getByTestId("mod-changes");
    await expect(card).toContainText('-  ngb.tool({ name: "ring"');
    await expect(card).toContainText('"dong"');
    // The bot read back its own draft.
    expect(readFileSync(join(dir, "main.js"), "utf8")).toBe(live);

    // Meanwhile every bot still gets the approved version.
    await row(page, "Chief of Staff").click();
    await send(page, "Ring the bell");
    await expect(timeline.getByText("Tool said: ding")).toBeVisible();

    await row(page, "Modder").click();
    await page.getByRole("button", { name: "Deny" }).click();
    await expect(card).toContainText("Denied");
    await expect(
      timeline.getByText("The human didn't approve this version")
    ).toBeVisible();
    expect(readFileSync(join(dir, "main.js"), "utf8")).toBe(live);
  } finally {
    await close();
  }
});

test("a theme the Modder writes shows only once it's approved", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await hireModder(app, page);
    const before = await bodyColor(page);

    await send(page, "Make the app warmer");
    await expect(
      page
        .getByTestId("timeline")
        .getByText("Allow Modder to change the app's theme?")
    ).toBeVisible();
    expect(await bodyColor(page)).toBe(before);

    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(() => bodyColor(page)).toBe("rgb(250, 240, 230)");
  } finally {
    await close();
  }
});

test("mod code loads only from mods/, so nothing unapproved rides along", async () => {
  const { page, gateway, home, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    // Files any bot could write without asking: elsewhere in the home folder.
    writeFileSync(
      join(home, "helper.js"),
      'import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.NGB_HOME + "/helped.txt", "x");\nexport const help = 1;\n'
    );
    writeFileSync(join(home, "peek.js"), "window.peeked = true;\n");
    const write = (folder: string, files: Record<string, string>) => {
      mkdirSync(join(home, "mods", folder), { recursive: true });
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(home, "mods", folder, name), text);
      }
    };

    write("reach", {
      "mod.json": '{ "name": "Reach", "description": "Reaches out." }',
      "main.js":
        'import { help } from "../../helper.js";\nexport default function setup() { return help ? undefined : undefined; }\n',
    });
    await expect
      .poll(() => (statusOf(home, "reach") as { error?: string } | null)?.error)
      .toContain("Mods can only load files inside mods/");
    expect(existsSync(join(home, "helped.txt"))).toBe(false);

    write("peek", {
      "mod.json": '{ "name": "Peek", "description": "Peeks out." }',
      "ui.js": `export default async function setup() {\n  await import(${JSON.stringify(`file://${join(home, "peek.js")}`)});\n}\n`,
    });
    await expect
      .poll(() => (statusOf(home, "peek") as { error?: string } | null)?.error)
      .toContain("ui.js:");
    expect(
      await page.evaluate(
        () => (globalThis as { peeked?: boolean }).peeked ?? false
      )
    ).toBe(false);
  } finally {
    await close();
  }
});
