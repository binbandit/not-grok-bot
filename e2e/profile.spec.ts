import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { FakeGitHub } from "./fake-gh/gh";
import { launchApp, onboard } from "./helpers";

const FIXTURES = join(import.meta.dirname, "fixtures");
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
/** The photo as the window gets it: a data URL of the picture as saved. */
const PNG = /^data:image\/png;base64,/u;
const GIF = /^data:image\/gif;base64,/u;

/** Settings and the sidebar in light and dark, when the run keeps screenshots. */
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

/** Answers the next file picker with `path`, as if the human chose it. */
const willChoose = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [filePath] });
  }, path);

test("your GitHub photo shows on its own, and a GIF of your own takes its place", async () => {
  // GitHub's photo server, on this Mac.
  const asked: string[] = [];
  const avatars = createServer((request, response) => {
    asked.push(request.url ?? "");
    response.setHeader("content-type", "image/png");
    response.end(readFileSync(join(FIXTURES, "github.png")));
  });
  await new Promise<void>((done) => avatars.listen(0, "127.0.0.1", done));
  const { port } = avatars.address() as AddressInfo;
  const state = join(mkdtempSync(join(tmpdir(), "ngb-gh-")), "state.json");
  const github: FakeGitHub = {
    origin: "",
    prs: [],
    checks: {},
    calls: [],
    user: {
      login: "sam",
      avatar_url: `http://127.0.0.1:${port}/u/7?v=4`,
    },
  };
  writeFileSync(state, JSON.stringify(github));

  const { app, page, gateway, close, dataDir, restart } = await launchApp({
    path: [join(import.meta.dirname, "fake-gh")],
    env: { FAKE_GH_STATE: state },
  });
  try {
    await onboard(page, gateway.url);
    const footer = page.locator("aside footer");
    await expect(footer.locator("img")).toHaveAttribute("src", PNG);
    // Sharp at twice the size it's shown.
    expect(asked).toEqual(["/u/7?v=4&s=256"]);

    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog");
    await expect(settings.getByText("Photo", { exact: true })).toBeVisible();
    await expect(
      settings.getByRole("button", { name: "Use GitHub photo" })
    ).toHaveCount(0);
    await shot(page, "photo-github");

    // A file that only looks like a picture is turned down, plainly.
    const fake = join(dataDir, "not-a-picture.png");
    writeFileSync(fake, "just text");
    await willChoose(app, fake);
    await settings.getByRole("button", { name: "Choose…" }).click();
    await expect(
      settings.getByText("That isn't a picture the app can show")
    ).toBeVisible();
    await expect(footer.locator("img")).toHaveAttribute("src", PNG);

    // A GIF of your own replaces it, and moves.
    await willChoose(app, join(FIXTURES, "photo.gif"));
    await settings.getByRole("button", { name: "Choose…" }).click();
    const photo = footer.locator("img");
    await expect(photo).toHaveAttribute("src", GIF);
    const before = await photo.screenshot();
    await page.waitForTimeout(400);
    expect((await photo.screenshot()).equals(before)).toBe(false);
    await expect(
      settings.getByRole("button", { name: "Use GitHub photo" })
    ).toBeVisible();
    await shot(page, "photo-gif");

    // It's kept, and GitHub's doesn't come back over it.
    const fresh = await restart();
    await expect(fresh.page.locator("aside footer img")).toHaveAttribute(
      "src",
      GIF
    );
    expect(asked).toHaveLength(1);

    // Removed, it's your initials; GitHub's comes back when you ask for it.
    await fresh.page.getByRole("button", { name: "Settings" }).click();
    const again = fresh.page.getByRole("dialog");
    await again.getByRole("button", { name: "Remove" }).click();
    await expect(fresh.page.locator("aside footer img")).toHaveCount(0);
    await shot(fresh.page, "photo-initials");
    await again.getByRole("button", { name: "Use GitHub photo" }).click();
    await expect(fresh.page.locator("aside footer img")).toHaveAttribute(
      "src",
      PNG
    );
  } finally {
    await close();
    avatars.close();
  }
});
