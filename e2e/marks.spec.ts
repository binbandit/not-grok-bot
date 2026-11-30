import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Mark } from "../src/shared/types";
import { launchApp, onboard } from "./helpers";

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

type Snapshot = { bots: { name: string; mark: Mark }[] };

const markOf = async (page: Page, name: string) => {
  const { bots } = await invoke<Snapshot>(page, "bootstrap");
  return bots.find((bot) => bot.name === name)?.mark;
};

const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
/** The window in light and dark, when the run keeps screenshots. */
const shot = async (page: Page, name: string) => {
  if (!SCREENSHOTS) {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    // biome-ignore lint/performance/noAwaitInLoops: one look at a time.
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(SCREENSHOTS, `${name}-${colorScheme}.png`),
    });
  }
  await page.emulateMedia({ colorScheme: null });
};

test("a new bot's look is picked part by part, and Shuffle deals one nobody on the team has", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page.getByRole("button", { name: "Create a bot" }).click();

    const picker = page.getByTestId("look-picker");
    const part = (name: string) =>
      picker.getByRole("button", { name, exact: true });
    await part("Shape").click();
    await part("Heart").click();
    await expect(part("Heart")).toHaveAttribute("aria-pressed", "true");
    await part("Eyes").click();
    await part("Wink").click();
    await part("Color").click();
    await part("Navy").click();
    await expect(part("Navy")).toHaveAttribute("aria-pressed", "true");
    await shot(page, "look-new-bot");

    await page.getByLabel("Name").fill("Painter");
    await page.getByRole("button", { name: "Create bot" }).click();
    await expect(page.getByTestId("timeline")).toBeVisible();
    expect(await markOf(page, "Painter")).toEqual({
      color: "navy",
      shape: "heart",
      eyes: "wink",
    });

    // The same picker in its details, changing the bot as it goes.
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("button", { name: "Change look" }).click();
    await shot(page, "look-details-color");
    await part("Eyes").click();
    await shot(page, "look-details-eyes");
    // Slanted eyes are the default, so they're stored as no eyes at all.
    await part("Slanted eyes").click();
    await expect
      .poll(() => markOf(page, "Painter"))
      .toEqual({ color: "navy", shape: "heart" });

    await picker.getByRole("button", { name: "Shuffle" }).click();
    await expect
      .poll(() => markOf(page, "Painter"))
      .not.toEqual({ color: "navy", shape: "heart" });
    const { bots } = await invoke<Snapshot>(page, "bootstrap");
    const looks = bots.map(({ mark }) =>
      [mark.color, mark.shape, mark.eyes ?? "slanted"].join("/")
    );
    expect(new Set(looks).size).toBe(bots.length);
    // A color the first bot doesn't have, since most are still free.
    const [first, painter] = [bots[0]?.mark, await markOf(page, "Painter")];
    expect(painter?.color).not.toBe(first?.color);
    await part("Shape").click();
    await shot(page, "look-details-shape");
  } finally {
    await close();
  }
});
