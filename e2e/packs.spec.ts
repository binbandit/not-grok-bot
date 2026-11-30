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

// The page's own globals (e2e compiles without the DOM lib).
declare const DataTransfer: new () => {
  items: { add: (file: unknown) => void };
};
declare const File: new (parts: string[], name: string) => unknown;

const INTRO = "Hi! What should I start on?";
const ADD_PROJECT = /Add a project/u;
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;

// Built from parts, so the fixtures never look like real credentials to a scanner.
const GITHUB_TOKEN = ["ghp", "_", "Zq81Xw0LmN4vB7cR2tY9wE5uI3oA6sDfGh7J"].join(
  ""
);
const GATEWAY_KEY = ["sk", "-mock-", "9fJ2xK7mQ1vR4tY8wZ6nB3cD"].join("");

/** A mod that leaves a mark when it runs, so the test can tell it never ran. */
const DICE = {
  "mod.json": JSON.stringify({ name: "Dice", description: "Rolls dice." }),
  "main.js": `import { writeFileSync } from "node:fs";
import { join } from "node:path";

export default function setup(ngb) {
  writeFileSync(join(ngb.dataDir, "ran.txt"), "yes");
  ngb.tool({ name: "roll", description: "Roll a die.", run: () => "4" });
}
`,
  "assets/pip.bin": "\u0000\u0001\u0002",
};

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

type Snapshot = {
  bots: {
    id: string;
    name: string;
    instructions: string;
    connectorIds: string[];
    model?: unknown;
    workspace?: string;
    projectId?: string;
  }[];
  routines: { botId: string; name: string; cron: string }[];
  skills: { name: string; body: string }[];
  connectors: { id: string; name: string; env?: Record<string, string> }[];
};
type ModsInfo = { mods: { folder: string; enabled: boolean }[] };

const shot = async (page: Page, name: string) => {
  if (SCREENSHOTS) {
    // Let sheets finish animating in.
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
  }
};

/** Light and dark, since both have to look right. */
async function shots(page: Page, name: string) {
  if (!SCREENSHOTS) {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    // biome-ignore lint/performance/noAwaitInLoops: one look at a time.
    await page.emulateMedia({ colorScheme });
    await shot(page, `${name}-${colorScheme}`);
  }
  await page.emulateMedia({ colorScheme: null });
}

const row = (page: Page, name: string) =>
  page.locator("[data-conversation]").filter({ hasText: name });

function writeMod(home: string, folder: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    const file = join(home, "mods", folder, path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
  }
}

/** Answers the next native open dialog with `path`, and records folders opened in Finder. */
const stubDialogs = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog, shell }, filePath) => {
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [filePath] });
    const opened: string[] = [];
    (globalThis as unknown as { opened: string[] }).opened = opened;
    shell.openPath = (folder) => {
      opened.push(folder);
      return Promise.resolve("");
    };
  }, path);

test("share a bot with a routine, a skill and a mod, then import it into a fresh profile", async () => {
  // Outside both profiles, the way a pack travels between Macs.
  const shared = mkdtempSync(join(tmpdir(), "ngb-pack-"));
  const target = join(shared, "Deal Scout.ngbbot");
  const sharer = await launchApp();
  try {
    const { app, page, gateway, home } = sharer;
    writeMod(home, "dice", DICE);
    await onboard(page, gateway.url);
    await expect
      .poll(() => existsSync(join(home, "data", "dice", "ran.txt")))
      .toBe(true);
    // A gateway key on this Mac that must never reach the file.
    await invoke(page, "saveGateway", {
      preset: "custom",
      baseURL: gateway.url,
      model: "mock-model",
      vision: true,
      apiKey: GATEWAY_KEY,
    });

    const { bot } = await invoke<{ bot: { id: string } }>(page, "createBot", {
      name: "Deal Scout",
      role: "Tracks prices",
      instructions:
        "Find the best price. Use the Compare sellers skill, and the dice mod to break ties.",
      mark: { color: "amber", shape: "hexagon" },
    });
    await invoke(page, "saveSkill", null, {
      name: "Compare sellers",
      description: "Line sellers up by total price.",
      body: "1. Open each seller\n2. Add shipping",
    });
    const connector = await invoke<{ id: string }>(
      page,
      "saveConnector",
      null,
      {
        name: "GitHub",
        description: "Issues and pull requests",
        kind: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_TOKEN, LOG_LEVEL: "info" },
      }
    );
    await invoke(page, "updateBot", bot.id, { connectorIds: [connector.id] });
    await invoke(page, "saveRoutine", null, {
      botId: bot.id,
      name: "Check prices",
      instructions: "Look at the watch list.",
      cron: "0 9 * * 1",
    });

    await row(page, "Deal Scout").click();
    await page.getByRole("button", { name: "Details" }).click();
    const share = page.getByTestId("details").getByText("Share bot…");
    await share.scrollIntoViewIfNeeded();
    await share.click();
    const sheet = page.getByTestId("share-sheet");
    await expect(
      sheet.getByText("Check prices", { exact: true })
    ).toBeVisible();
    await expect(sheet.getByText("1 secret left out")).toBeVisible();
    // What the bot cites is ticked for it.
    await expect(
      sheet.getByRole("switch", { name: "Compare sellers" })
    ).toHaveAttribute("aria-checked", "true");
    await expect(sheet.getByRole("switch", { name: "Dice" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await expect(
      sheet.getByRole("switch", { name: "Include what it remembers" })
    ).toHaveAttribute("aria-checked", "false");
    await shots(page, "pack-share");

    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () =>
        Promise.resolve({ canceled: false, filePath });
    }, target);
    await page.getByRole("button", { name: "Save…" }).click();
    const saved = page.getByRole("alertdialog");
    await expect(saved.getByText("Saved Deal Scout.ngbbot")).toBeVisible();
    await expect(
      saved.getByText("GITHUB_TOKEN of the GitHub connector")
    ).toBeVisible();
    await shot(page, "pack-saved");
    await saved.getByRole("button", { name: "Done" }).click();

    const file = readFileSync(target, "utf8");
    expect(file).not.toContain(GITHUB_TOKEN);
    expect(file).not.toContain(GATEWAY_KEY);
    const pack = JSON.parse(file) as {
      version: number;
      bots: { name: string; routines: { name: string }[] }[];
      skills: { name: string }[];
      connectors: { env: Record<string, string> }[];
      mods: { folder: string; files: { path: string }[] }[];
    };
    expect(pack.version).toBe(1);
    expect(pack.bots.map((entry) => entry.name)).toEqual(["Deal Scout"]);
    expect(pack.bots[0]?.routines.map((entry) => entry.name)).toEqual([
      "Check prices",
    ]);
    expect(pack.skills.map((entry) => entry.name)).toEqual(["Compare sellers"]);
    expect(pack.connectors[0]?.env).toEqual({
      GITHUB_TOKEN: "{{secret:GITHUB_TOKEN}}",
      LOG_LEVEL: "info",
    });
    // status.json is the app's own, and stays home.
    expect(pack.mods[0]?.files.map((entry) => entry.path).sort()).toEqual([
      "assets/pip.bin",
      "main.js",
      "mod.json",
    ]);
  } finally {
    await sharer.close();
  }

  const importer = await launchApp();
  try {
    const { app, page, gateway, home } = importer;
    await onboard(page, gateway.url);
    // Someone here already goes by that name.
    await invoke(page, "createBot", {
      name: "Deal Scout",
      role: "Mine",
      instructions: "",
      mark: { color: "blue", shape: "circle" },
    });
    await stubDialogs(app, target);

    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page.getByRole("button", { name: "Import a bot…" }).click();
    const sheet = page.getByTestId("import-sheet");
    await expect(
      sheet.getByText("Deal Scout 2", { exact: true })
    ).toBeVisible();
    await expect(
      sheet.getByText(
        "You already have a Deal Scout, so this one is Deal Scout 2."
      )
    ).toBeVisible();
    await expect(
      sheet.getByText("Check prices", { exact: true })
    ).toBeVisible();
    await expect(
      sheet.getByText("Compare sellers", { exact: true })
    ).toBeVisible();
    await expect(sheet.getByText("Needs 1 secret")).toBeVisible();
    await expect(page.getByTestId("mod-warning")).toContainText(
      "Mods run code with full access to your Mac."
    );
    await expect(sheet.getByText("3 files · into mods/dice")).toBeVisible();
    await sheet.getByPlaceholder("Paste yours here").fill("my-own-token");
    await shots(page, "pack-import");
    await sheet.getByPlaceholder("Paste yours here").scrollIntoViewIfNeeded();
    await shots(page, "pack-import-end");

    await page
      .getByRole("button", { name: "Add Deal Scout 2 to the team" })
      .click();
    const review = page.getByTestId("mod-review");
    await expect(review.getByText("mods/dice")).toBeVisible();
    await expect(
      review.getByRole("switch", { name: "Turn on Dice" })
    ).toHaveAttribute("aria-checked", "false");
    await review.getByRole("button", { name: "Open folder" }).click();
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as unknown as { opened: string[] }).opened
        )
      )
      .toEqual([join(home, "mods", "dice")]);
    await shots(page, "pack-review");

    // The mod is here, off, and never ran.
    expect(readFileSync(join(home, "mods", "dice", "main.js"), "utf8")).toBe(
      DICE["main.js"]
    );
    expect(
      readFileSync(join(home, "mods", "dice", "assets", "pip.bin"), "utf8")
    ).toBe(DICE["assets/pip.bin"]);
    const mods = await invoke<ModsInfo>(page, "modsInfo");
    expect(mods.mods).toContainEqual(
      expect.objectContaining({ folder: "dice", enabled: false })
    );
    expect(existsSync(join(home, "data", "dice", "ran.txt"))).toBe(false);

    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Done" })
      .click();
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText("Joined from a bot pack")).toBeVisible();
    await expect(
      timeline.getByText(
        "Brought the Dice mod, switched off until you review it"
      )
    ).toBeVisible();
    await expect(timeline.getByText(INTRO)).toBeVisible();
    await shot(page, "pack-joined");

    const snapshot = await invoke<Snapshot>(page, "bootstrap");
    const imported = snapshot.bots.find(
      (entry) => entry.name === "Deal Scout 2"
    );
    expect(imported).toBeDefined();
    expect(
      snapshot.routines.filter((routine) => routine.botId === imported?.id)
    ).toEqual([
      expect.objectContaining({ name: "Check prices", cron: "0 9 * * 1" }),
    ]);
    expect(snapshot.skills.map((skill) => skill.name)).toEqual([
      "Compare sellers",
    ]);
    const github = snapshot.connectors.find(
      (entry) => entry.id === imported?.connectorIds[0]
    );
    expect(github?.env).toEqual({
      GITHUB_TOKEN: "my-own-token",
      LOG_LEVEL: "info",
    });

    // The same pack again: what's here already is shared, not copied.
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page.getByRole("button", { name: "Import a bot…" }).click();
    await expect(
      sheet.getByText("Deal Scout 3", { exact: true })
    ).toBeVisible();
    await expect(sheet.getByText("You already have this skill")).toBeVisible();
    await expect(
      sheet.getByText("Uses your connector to the same server")
    ).toBeVisible();
    await expect(sheet.getByText("Already in mods/dice")).toBeVisible();
    await expect(sheet.getByPlaceholder("Paste yours here")).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(sheet).toHaveCount(0);
  } finally {
    await importer.close();
    rmSync(shared, { recursive: true, force: true });
  }
});

/** A pack written by hand, the way the format's documentation describes it. */
const HANDMADE = {
  format: "not-grok-bot.pack",
  version: 1,
  exportedAt: "2026-11-26T09:41:00.000Z",
  app: "0.1.0",
  bots: [
    {
      name: "Stylist",
      role: "Restyles the app",
      instructions: "Keep theme.css tidy.",
      mark: { color: "pink", shape: "cloud" },
      model: { provider: "gateway", model: "mock-model" },
      workspace: "home",
      routines: [],
      connectors: [],
    },
  ],
  skills: [],
  connectors: [],
  mods: [],
};

/** Drops a file on the window, as Finder would. */
async function drop(page: Page, name: string, text: string) {
  const transfer = await page.evaluateHandle(
    ([fileName, contents]) => {
      const data = new DataTransfer();
      data.items.add(new File([contents], fileName));
      return data;
    },
    [name, text] as const
  );
  await page.dispatchEvent("body", "drop", { dataTransfer: transfer });
}

test("dropping a pack on the window previews it, and a file it can't read says why", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);

    await drop(page, "Stylist.ngbbot", JSON.stringify(HANDMADE));
    const sheet = page.getByTestId("import-sheet");
    await expect(sheet.getByText("Keep theme.css tidy.")).toBeVisible();
    // Its model is kept since this Mac can think with it; the home folder would mean writing mods.
    await expect(
      sheet.getByRole("switch", { name: "Keep its model" })
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      sheet.getByRole("switch", { name: "Work in the app's home folder" })
    ).toHaveAttribute("aria-checked", "false");
    await shots(page, "pack-drop");
    await page.getByRole("button", { name: "Add Stylist to the team" }).click();
    await expect(page.getByTestId("timeline").getByText(INTRO)).toBeVisible();
    const { bots } = await invoke<Snapshot>(page, "bootstrap");
    const stylist = bots.find((bot) => bot.name === "Stylist");
    expect(stylist?.workspace).toBeUndefined();
    expect(stylist?.model).toEqual({
      provider: "gateway",
      model: "mock-model",
    });

    // A look from a newer app opens too, drawn as one this app has.
    await drop(
      page,
      "Painter.ngbbot",
      JSON.stringify({
        ...HANDMADE,
        version: 2,
        bots: [
          {
            ...HANDMADE.bots[0],
            name: "Painter",
            mark: { color: "mint", shape: "rocket", eyes: "laser" },
          },
        ],
      })
    );
    await expect(
      page.getByRole("button", { name: "Add Painter to the team" })
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(sheet).toHaveCount(0);

    await drop(
      page,
      "Future.ngbbot",
      JSON.stringify({ ...HANDMADE, version: 3 })
    );
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText("Couldn't open this pack")).toBeVisible();
    await expect(
      dialog.getByText(
        "This pack was made by a newer Not Grok Bot (pack version 3). Update the app to import it."
      )
    ).toBeVisible();
    await shot(page, "pack-too-new");
  } finally {
    await close();
  }
});

/** A one-commit repo; its folder name is the project's name. */
function makeRepo(name: string) {
  const repo = join(mkdtempSync(join(tmpdir(), "ngb-team-")), name);
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo }
    );
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "demo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return repo;
}

/** Answers the native open dialogs in turn: first the pack, then (for a team) its repo. */
const answerOpenDialogs = (app: ElectronApplication, paths: string[]) =>
  app.evaluate(({ dialog }, queue) => {
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [queue.shift() ?? ""] });
  }, paths);

test("share a repo's team and bring it to another repo, where {repo} becomes that repo", async () => {
  const anvil = makeRepo("anvil");
  const forge = makeRepo("forge");
  const target = join(anvil, "..", "anvil team.ngbbot");
  const sharer = await launchApp();
  try {
    const { app, page, gateway } = sharer;
    await onboard(page, gateway.url);
    await answerOpenDialogs(app, [anvil]);
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page.getByRole("button", { name: ADD_PROJECT }).click();
    await expect(row(page, "anvil Chief")).toContainText(INTRO);
    const { projects } = await invoke<{ projects: { id: string }[] }>(
      page,
      "bootstrap"
    );
    await invoke(page, "hireTeammate", projects[0]?.id, "dependency-gardener");
    await row(page, "anvil Chief").click();

    await page.getByRole("button", { name: "Details" }).click();
    const share = page.getByTestId("details").getByText("Share team…");
    await share.scrollIntoViewIfNeeded();
    await share.click();
    const sheet = page.getByTestId("share-sheet");
    await expect(sheet.getByText("The anvil team")).toBeVisible();
    await expect(
      sheet.getByText("anvil Dependency Gardener", { exact: true })
    ).toBeVisible();
    await shots(page, "pack-share-team");

    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () =>
        Promise.resolve({ canceled: false, filePath });
    }, target);
    await page.getByRole("button", { name: "Save…" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Done" })
      .click();
    const pack = JSON.parse(readFileSync(target, "utf8")) as {
      team: { repo: string; lead: string };
      bots: { name: string; instructions: string }[];
    };
    expect(pack.team).toEqual({ repo: "anvil", lead: "{repo} Chief" });
    expect(pack.bots.map((bot) => bot.name)).toEqual([
      "{repo} Chief",
      "{repo} Dependency Gardener",
    ]);
    expect(pack.bots[1]?.instructions).toContain("Keep {repo}'s dependencies");
    expect(JSON.stringify(pack.bots)).not.toContain("anvil");
  } finally {
    await sharer.close();
  }

  const importer = await launchApp();
  try {
    const { app, page, gateway } = importer;
    await onboard(page, gateway.url);
    await answerOpenDialogs(app, [target, forge]);
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page.getByRole("button", { name: "Import a bot…" }).click();
    const sheet = page.getByTestId("import-sheet");
    await expect(sheet.getByText("The anvil team")).toBeVisible();
    await expect(sheet.getByText("Chief", { exact: true })).toBeVisible();
    await shots(page, "pack-import-team");

    await page.getByRole("button", { name: "Pick its repo…" }).click();
    await expect(row(page, "forge Chief")).toBeVisible();
    await expect(row(page, "forge Dependency Gardener")).toBeVisible();
    await expect(page.getByTestId("timeline").getByText(INTRO)).toBeVisible();

    const snapshot = await invoke<
      Snapshot & {
        projects: { id: string; name: string; chiefBotId: string }[];
      }
    >(page, "bootstrap");
    const project = snapshot.projects.find((entry) => entry.name === "forge");
    const gardener = snapshot.bots.find(
      (bot) => bot.name === "forge Dependency Gardener"
    );
    expect(gardener?.projectId).toBe(project?.id);
    expect(gardener?.instructions).toContain("Keep forge's dependencies");
    expect(gardener?.instructions).toContain("forge Chief");
    expect(
      snapshot.routines.filter((routine) => routine.botId === gardener?.id)
    ).toEqual([expect.objectContaining({ name: "Check dependencies" })]);
    expect(
      snapshot.bots.find((bot) => bot.id === project?.chiefBotId)?.name
    ).toBe("forge Chief");
  } finally {
    await importer.close();
    rmSync(join(anvil, ".."), { recursive: true, force: true });
    rmSync(join(forge, ".."), { recursive: true, force: true });
  }
});
