import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Teammates that keep working without the human minding the app: Pause All
// holds the team without losing anything, the Mac stays awake while bots
// work, and the app can open at login. Tests run without the menu bar item
// (NGB_BACKGROUND), so pausing goes through the app menu and the sidebar.

const PAUSE = "Pause All Bots";
const RESUME = "Resume All Bots";

/** Clicks an item in the app's own menu (the one named for the app). */
async function pickAppMenu(app: ElectronApplication, label: string) {
  await app.evaluate(({ app: electronApp, Menu }, itemLabel) => {
    const item = Menu.getApplicationMenu()
      ?.items.find((top) => top.label === electronApp.name)
      ?.submenu?.items.find((entry) => entry.label === itemLabel);
    if (!item) {
      throw new Error(`No app menu item ${itemLabel}`);
    }
    item.click();
  }, label);
}

/** Labels in the app's own menu, to see whether it offers Pause or Resume. */
const appMenuLabels = (app: ElectronApplication) =>
  app.evaluate(({ app: electronApp, Menu }) =>
    (
      Menu.getApplicationMenu()
        ?.items.find((top) => top.label === electronApp.name)
        ?.submenu?.items.map((entry) => entry.label) ?? []
    ).filter(Boolean)
  );

/** Tracks power save blockers as they're taken and let go, passing the calls through. */
async function watchKeepAwake(app: ElectronApplication) {
  await app.evaluate(({ powerSaveBlocker }) => {
    const held = new Set<number>();
    (globalThis as { heldAwake?: Set<number> }).heldAwake = held;
    const start = powerSaveBlocker.start.bind(powerSaveBlocker);
    const stop = powerSaveBlocker.stop.bind(powerSaveBlocker);
    powerSaveBlocker.start = (type) => {
      const id = start(type);
      held.add(id);
      return id;
    };
    powerSaveBlocker.stop = (id) => {
      held.delete(id);
      return stop(id);
    };
  });
  return () =>
    app.evaluate(
      () =>
        ((globalThis as { heldAwake?: Set<number> }).heldAwake?.size ?? 0) > 0
    );
}

const send = async (page: Page, text: string) => {
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("composer").press("Enter");
};

test("Pause All holds new turns until Resume picks them up", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");
    const banner = page.getByTestId("paused");
    await expect(banner).toHaveCount(0);
    expect(await appMenuLabels(app)).toContain(PAUSE);

    await pickAppMenu(app, PAUSE);
    await expect(banner).toContainText("Bots are paused");
    await expect.poll(() => appMenuLabels(app)).toContain(RESUME);

    // The message waits: nothing reaches the model while the team is paused.
    const asked = gateway.requests.length;
    await send(page, "Coffee or tea?");
    await expect(timeline.getByText("Coffee or tea?")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(gateway.requests.length).toBe(asked);
    await expect(timeline.getByText("Coffee it is.")).toHaveCount(0);

    await banner.getByRole("button", { name: "Resume" }).click();
    await expect(timeline.getByText("Coffee it is.")).toBeVisible();
    await expect(banner).toHaveCount(0);
    await expect.poll(() => appMenuLabels(app)).toContain(PAUSE);
  } finally {
    await close();
  }
});

test("a running turn stops at its next step and carries on after Resume", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");
    const banner = page.getByTestId("paused");
    const awake = await watchKeepAwake(app);
    await expect.poll(awake).toBe(false);

    const asked = gateway.requests.length;
    await send(page, "Write the notes step by step");
    await expect(timeline.getByText("Saved one.txt")).toBeVisible();
    // The Mac stays awake while the bot works.
    await expect.poll(awake).toBe(true);
    // The model is slow with the second step: pause before it comes back.
    await expect.poll(() => gateway.requests.length).toBe(asked + 2);
    await pickAppMenu(app, PAUSE);
    await expect(banner).toContainText("Wrapping up a step");

    // The second step never runs, and the turn ends without a "stopped" line.
    await expect(banner).toContainText("Nothing new starts");
    await expect.poll(awake).toBe(false);
    await page.waitForTimeout(500);
    expect(gateway.requests.length).toBe(asked + 2);
    await expect(timeline.getByText("Saved two.txt")).toHaveCount(0);
    await expect(timeline.getByText("stopped", { exact: false })).toHaveCount(
      0
    );

    await banner.getByRole("button", { name: "Resume" }).click();
    await expect(timeline.getByText("Picked it back up.")).toBeVisible();
    // Picked up where it stopped: told so, not started over.
    const resumed = gateway.requests.at(-1) ?? [];
    expect(JSON.stringify(resumed.at(-1))).toContain(
      "The team was paused partway through this"
    );
    await expect(timeline.getByText("Saved two.txt")).toHaveCount(0);
    await expect.poll(awake).toBe(false);
  } finally {
    await close();
  }
});

test("a pause outlasts a restart", async () => {
  const { app, page, gateway, restart, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await pickAppMenu(app, PAUSE);
    await expect(page.getByTestId("paused")).toBeVisible();

    const { page: reopened } = await restart();
    await expect(reopened.getByTestId("paused")).toContainText(
      "Bots are paused"
    );
  } finally {
    await close();
  }
});

test("Open at login asks macOS to open the app, and says when macOS needs an OK", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    // Never the real login items: macOS's side is played here.
    await app.evaluate(({ app: electronApp }) => {
      const login = {
        status: "not-registered" as
          | "not-registered"
          | "enabled"
          | "requires-approval",
        asked: [] as boolean[],
      };
      (globalThis as { login?: typeof login }).login = login;
      electronApp.getLoginItemSettings = () => ({
        openAtLogin: login.status === "enabled",
        wasOpenedAtLogin: false,
        status: login.status,
        executableWillLaunchAtLogin: false,
        launchItems: [],
      });
      electronApp.setLoginItemSettings = ({ openAtLogin = false }) => {
        login.asked.push(openAtLogin);
        login.status = openAtLogin ? "enabled" : "not-registered";
      };
    });
    const asked = () =>
      app.evaluate(
        () => (globalThis as { login?: { asked: boolean[] } }).login?.asked
      );

    await page.getByRole("button", { name: "Settings" }).click();
    const toggle = page.getByRole("switch", { name: "Open at login" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(await asked()).toEqual([true]);

    // macOS can hold a new login item until the human allows it.
    await app.evaluate(() => {
      const { login } = globalThis as { login?: { status: string } };
      if (login) {
        login.status = "requires-approval";
      }
    });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(
      page.getByText("Allow Not Grok Bot in System Settings → Login Items.")
    ).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(await asked()).toEqual([true, false]);
    await expect(
      page.getByText("Opens in the menu bar, so routines keep running")
    ).toBeVisible();
  } finally {
    await close();
  }
});
