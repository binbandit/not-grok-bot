import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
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

const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
/** The sidebar in light and dark, when the run keeps screenshots. */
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

const TEAM = [
  { name: "Launch Bot", mark: { color: "teal", shape: "circle" } },
  { name: "Inbox Manager", mark: { color: "blue", shape: "blob" } },
  { name: "Mktg Data", mark: { color: "purple", shape: "circle" } },
  { name: "New Hires", mark: { color: "blue", shape: "circle" } },
  { name: "Expense Manager", mark: { color: "orange", shape: "circle" } },
] as const;

test("pinned chats sit up top as big marks, in the order they were pinned", async () => {
  const { page, gateway, close, restart } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await Promise.all(
      TEAM.map(({ name, mark }) =>
        invoke(page, "createBot", {
          name,
          role: "Helps out",
          instructions: "",
          mark,
        })
      )
    );
    const pins = page.getByTestId("pins");
    const chat = (name: string) =>
      page.locator("aside [data-conversation]", { hasText: name });
    const choose = async (name: string, label: "Pin" | "Unpin") => {
      await chat(name).click({ button: "right" });
      await page.getByRole("menuitem", { name: label, exact: true }).click();
    };

    await expect(pins).toHaveCount(0);
    await choose("Mktg Data", "Pin");
    await choose("Launch Bot", "Pin");
    await choose("Inbox Manager", "Pin");

    // In pin order, each once: up top, out of the list.
    const pinned = pins.locator("[data-conversation]");
    await expect(pinned).toHaveText([
      "Mktg Data",
      "Launch Bot",
      "Inbox Manager",
    ]);
    await expect(chat("Launch Bot")).toHaveCount(1);

    await chat("Launch Bot").click();
    await expect(chat("Launch Bot")).toHaveAttribute("aria-current", "true");
    await shot(page, "pins");

    // Pins (and their order) are kept, and unpinning puts a chat back in the list.
    const fresh = await restart();
    const freshPins = fresh.page
      .getByTestId("pins")
      .locator("[data-conversation]");
    await expect(freshPins).toHaveText([
      "Mktg Data",
      "Launch Bot",
      "Inbox Manager",
    ]);
    await fresh.page
      .locator("aside [data-conversation]", { hasText: "Mktg Data" })
      .click({ button: "right" });
    await fresh.page
      .getByRole("menuitem", { name: "Unpin", exact: true })
      .click();
    await expect(freshPins).toHaveText(["Launch Bot", "Inbox Manager"]);
    await expect(
      fresh.page.locator("nav > [data-conversation]", { hasText: "Mktg Data" })
    ).toHaveCount(1);
  } finally {
    await close();
  }
});
