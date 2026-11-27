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
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// A mod's ui.js runs in the window: slots, replaced pieces and the call bridge.

const INTRO = "Hi! What should I start on?";
/** What status.json says of a ui.js that doesn't parse: the error and its line. */
const UI_SYNTAX_ERROR = /^ui\.js: SyntaxError: .+ \(ui\.js:3\)$/u;

/** A sidebar widget, a message menu item backed by main.js, a Settings tab and a wrapped bot bubble. */
const STANDUP_UI = `
/** @param {import("../../ngb").NgbUi} ngb */
export default function setup(ngb) {
  const { h, ui, hooks } = ngb;

  ngb.slot("sidebar.bottom", function TeamCount() {
    const bots = hooks.useBots();
    return h(
      "div",
      { "data-testid": "team-count", className: "flex items-center gap-2 rounded-xl bg-surface px-3 py-2 text-[12.5px] text-fg-2" },
      h(ui.Icon, { name: "bot", size: 14 }),
      bots.length + (bots.length === 1 ? " bot" : " bots") + " on the team"
    );
  });

  ngb.slot("message.menu", ({ message }) =>
    message.kind === "bot"
      ? { label: "Pin to Standup", onClick: () => void ngb.call("pin", message.text) }
      : null
  );

  ngb.slot(
    "settings.tabs",
    () => h(ui.Group, { caption: "Posted every weekday at 9:00." }, h(ui.Row, null, "Standup notes")),
    { title: "Standup" }
  );

  ngb.replace("message.bot", ({ message, Original }) =>
    h(
      "div",
      { className: "flex w-full flex-col items-start" },
      h(Original),
      h("span", { "data-testid": "word-count", className: "text-fg-3 mt-1 ml-3 text-[11.5px]" }, message.text.split(" ").length + " words")
    )
  );
}
`;

const STANDUP_MAIN = `
/** @param {import("../../ngb").Ngb} ngb */
export default function setup(ngb) {
  ngb.handle("pin", (text, { bot }) => {
    ngb.post({ bot: bot.id, text: "Pinned: " + text });
    return true;
  });
}
`;

const BROKEN_UI = `
export default function setup(ngb) {
  ngb.slot("sidebar.top", () => {
    throw new Error("no weather today");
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

type UiStatus = {
  ok: boolean | null;
  error?: string;
  slots: string[];
  replaces: string[];
};
type Status = {
  ok: boolean;
  error?: string;
  ui?: UiStatus;
  runtimeError?: { in: string; error: string };
};

function readStatus(home: string, folder: string): Status | null {
  const file = join(home, "mods", folder, "status.json");
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Status)
    : null;
}

test("ui.js adds to the window and wraps a built-in piece, and a broken one stays in its corner", async () => {
  const home = mkdtempSync(join(tmpdir(), "ngb-home-"));
  writeMod(home, "standup", {
    "mod.json": JSON.stringify({
      name: "Standup",
      description: "Standup helpers.",
    }),
    "main.js": STANDUP_MAIN,
    "ui.js": STANDUP_UI,
  });
  writeMod(home, "weather", {
    "mod.json": JSON.stringify({ name: "Weather" }),
    "ui.js": BROKEN_UI,
  });
  const { page, gateway, close } = await launchApp({ env: { NGB_HOME: home } });
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");

    await expect(page.getByTestId("team-count")).toHaveText(
      "1 bot on the team"
    );
    await expect(timeline.getByTestId("word-count")).toHaveText("6 words");
    await expect
      .poll(() => readStatus(home, "standup")?.ui)
      .toEqual({
        ok: true,
        slots: ["sidebar.bottom", "message.menu", "settings.tabs"],
        replaces: ["message.bot"],
      });

    // The broken mod shows a small error where its piece would be; the sidebar still works.
    await expect(page.getByTestId("mod-error-weather")).toContainText(
      "Weather: no weather today (ui.js:4"
    );
    await expect
      .poll(() => readStatus(home, "weather")?.runtimeError)
      .toMatchObject({
        in: "slot sidebar.top",
        error: expect.stringContaining("no weather today (ui.js:4"),
      });
    await page.screenshot({
      path: "test-results/mod-ui-window.png",
      animations: "disabled",
    });

    // A menu item from ui.js calls into main.js.
    await timeline.getByText(INTRO).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pin to Standup" }).click();
    await expect(timeline.getByText(`Pinned: ${INTRO}`)).toBeVisible();

    // A mod's Settings tab sits with the built-in ones.
    await page.getByRole("button", { name: "Settings" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Standup" })
      .click();
    await expect(page.getByRole("dialog")).toContainText("Standup notes");
    await page.screenshot({
      path: "test-results/mod-ui-settings.png",
      animations: "disabled",
    });
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Mods" })
      .click();
    await expect(page.getByTestId("mod-standup")).toContainText(
      "Changes 4 places in the window"
    );
    await expect(page.getByTestId("mod-weather")).toContainText(
      "Error in slot sidebar.top: no weather today (ui.js:4"
    );
    await page.screenshot({
      path: "test-results/mod-ui-mods.png",
      animations: "disabled",
    });
    await page.keyboard.press("Escape");

    // A broken save keeps the last good ui.js running and says where it broke.
    writeMod(home, "standup", {
      "ui.js": "export default function setup(ngb) {\n  ngb.slot(\n}\n",
    });
    await expect
      .poll(() => readStatus(home, "standup")?.ui?.ok, { timeout: 10_000 })
      .toBe(false);
    expect(readStatus(home, "standup")?.error).toMatch(UI_SYNTAX_ERROR);
    await expect(page.getByTestId("team-count")).toBeVisible();

    // Fixing it swaps the new version in.
    writeMod(home, "standup", {
      "ui.js": STANDUP_UI.replace('" on the team"', '" here"'),
    });
    await expect(page.getByTestId("team-count")).toHaveText("1 bot here");
    await expect.poll(() => readStatus(home, "standup")?.ok).toBe(true);
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("safe mode skips ui.js too", async () => {
  const home = mkdtempSync(join(tmpdir(), "ngb-home-"));
  writeMod(home, "standup", {
    "mod.json": JSON.stringify({ name: "Standup" }),
    "ui.js": STANDUP_UI,
  });
  const { page, gateway, close } = await launchApp({
    env: { NGB_HOME: home, NGB_SAFE_MODE: "1" },
  });
  try {
    await onboard(page, gateway.url);
    await expect(page.getByTestId("timeline").getByText(INTRO)).toBeVisible();
    await expect(page.getByTestId("team-count")).toHaveCount(0);
    await expect(page.getByTestId("word-count")).toHaveCount(0);
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});

/** A footer under each bot message that says whether its chat is pinned. */
const PIN_FOOTER_UI = `
export default function setup(ngb) {
  ngb.slot("message.footer", ({ message, conversation }) =>
    message.kind === "bot"
      ? ngb.h("span", { "data-testid": "pin-footer" }, conversation.pinned ? "In a pinned chat" : "In a chat")
      : null
  );
}
`;

test("a message footer follows its chat as the chat changes", async () => {
  const home = mkdtempSync(join(tmpdir(), "ngb-home-"));
  writeMod(home, "pin-footer", {
    "mod.json": JSON.stringify({ name: "Pin footer" }),
    "ui.js": PIN_FOOTER_UI,
  });
  const { page, gateway, close } = await launchApp({ env: { NGB_HOME: home } });
  try {
    await onboard(page, gateway.url);
    const footer = page.getByTestId("timeline").getByTestId("pin-footer");
    await expect(footer).toHaveText("In a chat");
    // The message stays as it was; only its chat changes.
    await page.locator("aside [data-conversation]").first().click({
      button: "right",
    });
    await page.getByRole("menuitem", { name: "Pin" }).click();
    await expect(footer).toHaveText("In a pinned chat");
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});
