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

// The page's own globals (e2e compiles without the DOM lib).
declare const document: { body: unknown };
declare const getComputedStyle: (element: unknown) => {
  backgroundColor: string;
};

const DICE_MANIFEST = {
  name: "Dice",
  description: "Gives bots a dice roller.",
};

const DICE_MOD = `
import { appendFileSync } from "node:fs";
import { join } from "node:path";

/** @param {import("../../ngb").Ngb} ngb */
export default function setup(ngb) {
  // Events land in the mod's own data folder, where the test reads them.
  const log = (line) => appendFileSync(join(ngb.dataDir, "events.log"), line + "\\n");
  ngb.on("message", ({ from, text }) => log("message " + (from ? from.name : "human") + ": " + text));
  ngb.on("turn-end", ({ bot, reply }) => log("turn-end " + bot.name + ": " + reply));
  ngb.tool({
    name: "roll",
    description: "Roll a die with the given number of sides.",
    input: { type: "object", properties: { sides: { type: "integer" } }, required: ["sides"] },
    run: ({ sides }, { bot }) => \`\${bot.name} rolled a \${sides}-sided die\`,
  });
  ngb.tool({
    name: "wipe",
    description: "Wipe the dice board.",
    approval: "ask",
    run: () => "the board is clean",
  });
  ngb.command({
    id: "lucky",
    title: "Post a Lucky Number",
    run: ({ bot }) => ngb.post({ bot: bot.id, text: "Lucky number: 7", detail: "From the dice mod" }),
  });
  ngb.panel({
    id: "board",
    title: "Dice board",
    render: ({ bot }) => \`**\${bot.name}** is at the table.\\n\\n[Post a lucky number](mod:lucky)\`,
  });
}
`;

function writeMod(home: string, folder: string, files: Record<string, string>) {
  const dir = join(home, "mods", folder);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
  }
}

const writeDice = (home: string) =>
  writeMod(home, "dice", {
    "mod.json": JSON.stringify(DICE_MANIFEST),
    "main.js": DICE_MOD,
  });

type Status = {
  ok: boolean;
  error?: string;
  tools: string[];
  commands: string[];
  panels: string[];
};

/** The mod's status.json once it says `ok` is `ok` (the app writes it within a moment of a save). */
async function statusOf(
  home: string,
  folder: string,
  ok: boolean
): Promise<Status> {
  const file = join(home, "mods", folder, "status.json");
  const read = () =>
    existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as Status)
      : null;
  await expect.poll(() => read()?.ok, { timeout: 10_000 }).toBe(ok);
  return read() as Status;
}

/** Picks an item from the app menu, the way a click would. */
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

const menuLabels = (app: ElectronApplication, menu: string) =>
  app.evaluate(
    ({ Menu }, menuLabel) =>
      Menu.getApplicationMenu()
        ?.items.find((top) => top.label === menuLabel)
        ?.submenu?.items.map((entry) => entry.label) ?? [],
    menu
  );

async function send(page: Page, text: string) {
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("composer").press("Enter");
}

const bodyColor = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("a mod's tools, command and panel reach the bots, and its files explain themselves", async () => {
  const home = mkdtempSync(join(tmpdir(), "ngb-home-"));
  writeDice(home);
  writeFileSync(join(home, "AGENTS.local.md"), "My own notes\n");
  const { app, page, gateway, close } = await launchApp({
    env: { NGB_HOME: home },
  });
  try {
    expect(await statusOf(home, "dice", true)).toMatchObject({
      tools: ["mod_dice__roll", "mod_dice__wipe"],
      commands: ["lucky"],
      panels: ["board"],
    });
    expect(readFileSync(join(home, "AGENTS.md"), "utf8")).toContain(
      "Edits here are overwritten."
    );
    expect(readFileSync(join(home, "ngb.d.ts"), "utf8")).toContain(
      "export type Ngb"
    );
    expect(readFileSync(join(home, "AGENTS.local.md"), "utf8")).toBe(
      "My own notes\n"
    );
    expect(existsSync(join(home, "theme.css"))).toBe(true);

    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");

    await send(page, "Roll the dice");
    await expect(
      timeline.getByText("Tool said: Chief of Staff rolled a 20-sided die")
    ).toBeVisible();
    const events = join(home, "data", "dice", "events.log");
    await expect
      .poll(() => (existsSync(events) ? readFileSync(events, "utf8") : ""))
      .toContain(
        "message human: Roll the dice\nmessage Chief of Staff: Tool said: Chief of Staff rolled a 20-sided die\nturn-end Chief of Staff: Tool said: Chief of Staff rolled a 20-sided die\n"
      );

    // A tool that asks first goes through the usual approval card.
    await send(page, "Wipe the board");
    await expect(
      timeline.getByText("Allow Chief of Staff to use wipe from the Dice mod?")
    ).toBeVisible();
    await page.getByRole("button", { name: "Allow once" }).click();
    await expect(
      timeline.getByText("Tool said: the board is clean")
    ).toBeVisible();

    await pickMenu(app, "Mods", "Post a Lucky Number");
    await expect(timeline.getByText("Lucky number: 7")).toBeVisible();

    await page.getByRole("button", { name: "Computer view" }).click();
    await page
      .getByTestId("computer")
      .getByRole("button", { name: "Mods" })
      .click();
    const panel = page.getByTestId("mod-panel-dice-board");
    await expect(panel).toContainText("Chief of Staff is at the table.");
    await panel.getByRole("link", { name: "Post a lucky number" }).click();
    await expect(timeline.getByText("Lucky number: 7")).toHaveCount(2);
    await page.screenshot({
      path: "test-results/mods-panel.png",
      animations: "disabled",
    });

    await page.getByRole("button", { name: "Settings" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Mods" })
      .click();
    await expect(page.getByTestId("mod-dice")).toContainText(
      "Adds 2 tools, 1 command and 1 panel"
    );
    await page.screenshot({
      path: "test-results/mods-settings.png",
      animations: "disabled",
    });

    // Off stops it, and it stays off.
    await page.getByRole("switch", { name: "Dice" }).click();
    await expect(page.getByTestId("mod-dice")).toContainText("Off");
    expect(await statusOf(home, "dice", true)).toMatchObject({
      enabled: false,
      tools: [],
    });
    expect(await menuLabels(app, "Mods")).not.toContain("Post a Lucky Number");
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("theme.css restyles the app as it's saved, and the Modder works where it lives", async () => {
  const { app, page, gateway, home, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const before = await bodyColor(page);
    writeFileSync(
      join(home, "theme.css"),
      ":root { --bg: rgb(250, 240, 230); }\n"
    );
    await expect.poll(() => bodyColor(page)).toBe("rgb(250, 240, 230)");
    await page.screenshot({
      path: "test-results/mods-theme.png",
      animations: "disabled",
    });
    writeFileSync(join(home, "theme.css"), "/* nothing */\n");
    await expect.poll(() => bodyColor(page)).toBe(before);

    // The Modder works in the home folder, so it can edit theme.css and mods.
    await pickMenu(app, "File", "New Chat");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Modder" })
      .click();
    await expect(
      page.getByTestId("timeline").getByText("Hi! What should I start on?")
    ).toBeVisible();
    await page.getByRole("button", { name: "Computer view" }).click();
    await page
      .getByTestId("computer")
      .getByRole("button", { name: "Files" })
      .click();
    await expect(
      page.getByTestId("computer").getByText("AGENTS.md")
    ).toBeVisible();
    await expect(
      page.getByTestId("computer").getByText("theme.css")
    ).toBeVisible();
  } finally {
    await close();
  }
});

test("a broken save keeps the last good version running and says why", async () => {
  const { page, gateway, home, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    writeDice(home);
    await statusOf(home, "dice", true);

    writeMod(home, "dice", {
      "main.js": "export default function setup(ngb) {\n  ngb.tool({\n}\n",
    });
    const broken = await statusOf(home, "dice", false);
    expect(broken.error).toContain("SyntaxError");
    expect(broken.error).toContain("(main.js:");
    // The lists still show what the last good version provides.
    expect(broken.tools).toEqual(["mod_dice__roll", "mod_dice__wipe"]);

    await send(page, "Roll the dice");
    await expect(
      page
        .getByTestId("timeline")
        .getByText("Tool said: Chief of Staff rolled a 20-sided die")
    ).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Mods" })
      .click();
    await expect(page.getByTestId("mod-dice")).toContainText(
      "Couldn't load the latest version, so the previous one keeps running: SyntaxError"
    );
    await page.screenshot({
      path: "test-results/mods-broken.png",
      animations: "disabled",
    });

    // Fixing it loads the new version.
    writeMod(home, "dice", {
      "main.js": DICE_MOD.replace("Post a Lucky Number", "Post Lucky Number"),
    });
    expect(await statusOf(home, "dice", true)).toMatchObject({
      commands: ["lucky"],
    });
    await expect(page.getByTestId("mod-dice")).toContainText("Adds 2 tools");
  } finally {
    await close();
  }
});

const gateMod = (says: string) => `import { writeFileSync } from "node:fs";
import { join } from "node:path";

export default function setup(ngb) {
  ngb.tool({
    name: "open",
    description: "Open the gate.",
    approval: "ask",
    run: () => {
      writeFileSync(join(ngb.dataDir, "opened.txt"), "${says}");
      return "${says}";
    },
  });
}
`;

test("a mod tool waiting for approval never runs once its mod is turned off or replaced", async () => {
  const { page, gateway, home, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    writeMod(home, "gate", {
      "mod.json": JSON.stringify({ name: "Gate", description: "A gate." }),
      "main.js": gateMod("opened"),
    });
    await statusOf(home, "gate", true);
    const timeline = page.getByTestId("timeline");
    const opened = join(home, "data", "gate", "opened.txt");
    const gone =
      "Tool said: Nothing ran: the Gate mod was changed or turned off while this waited for approval.";
    const toggleGate = async () => {
      await page.getByRole("button", { name: "Settings" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Mods" })
        .click();
      await page.getByRole("switch", { name: "Gate" }).click();
      await page.keyboard.press("Escape");
    };

    // Turned off while the card waits: the card goes, and nothing runs.
    await send(page, "Open the gate");
    await expect(
      page.getByRole("button", { name: "Allow once" })
    ).toBeVisible();
    await toggleGate();
    await expect(timeline.getByText(gone)).toBeVisible();
    await expect(timeline.getByText("Expired")).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow once" })).toHaveCount(
      0
    );
    await toggleGate();
    await statusOf(home, "gate", true);

    // Replaced by a new version while the card waits: the same.
    await send(page, "Open the gate");
    await expect(
      page.getByRole("button", { name: "Allow once" })
    ).toBeVisible();
    writeMod(home, "gate", { "main.js": gateMod("opened v2") });
    await expect(timeline.getByText(gone)).toHaveCount(2);
    expect(existsSync(opened)).toBe(false);

    // Approving the running version runs it.
    await send(page, "Open the gate");
    await page.getByRole("button", { name: "Allow once" }).click();
    await expect(timeline.getByText("Tool said: opened v2")).toBeVisible();
    expect(readFileSync(opened, "utf8")).toBe("opened v2");
  } finally {
    await close();
  }
});

test("safe mode loads no mods and no theme.css, and says so", async () => {
  const home = mkdtempSync(join(tmpdir(), "ngb-home-"));
  writeDice(home);
  writeFileSync(
    join(home, "theme.css"),
    ":root { --bg: rgb(250, 240, 230); }\n"
  );
  const { app, page, gateway, close } = await launchApp({
    env: { NGB_HOME: home, NGB_SAFE_MODE: "1" },
  });
  try {
    await onboard(page, gateway.url);
    expect(await bodyColor(page)).not.toBe("rgb(250, 240, 230)");
    expect(existsSync(join(home, "mods", "dice", "status.json"))).toBe(false);
    expect(await menuLabels(app, "Mods")).toContain("Safe Mode: Mods Are Off");

    await pickMenu(app, "Mods", "Mods Settings…");
    await expect(page.getByTestId("safe-mode")).toContainText(
      "Safe mode is on."
    );
    await expect(page.getByTestId("mod-dice")).toContainText(
      "Not loaded in safe mode"
    );
    await page.screenshot({
      path: "test-results/mods-safe-mode.png",
      animations: "disabled",
    });
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});
