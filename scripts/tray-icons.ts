import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

// Renders the menu bar glyphs in resources/tray/*.svg to the PNGs the app
// loads: <name>.png at 18 points and <name>@2x.png for Retina menu bars.
// Run it after editing a glyph: bun scripts/tray-icons.ts

const folder = join(import.meta.dirname, "../resources/tray");
const SIZE = 18;

const browser = await chromium.launch();
try {
  for (const file of readdirSync(folder).filter((name) =>
    name.endsWith(".svg")
  )) {
    const svg = readFileSync(join(folder, file), "utf8");
    const name = file.slice(0, -".svg".length);
    for (const scale of [1, 2]) {
      // biome-ignore lint/performance/noAwaitInLoops: a handful of tiny screenshots, one page at a time.
      const page = await browser.newPage({
        viewport: { width: SIZE, height: SIZE },
        deviceScaleFactor: scale,
      });
      await page.setContent(
        `<style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`
      );
      await page.locator("svg").screenshot({
        path: join(folder, `${name}${scale === 2 ? "@2x" : ""}.png`),
        omitBackground: true,
      });
      await page.close();
    }
  }
} finally {
  await browser.close();
}
