// Renders an SVG to a PNG with Electron's own Chromium, offscreen, so the app
// icon (resources/icon.svg) builds into resources/icon.png the same everywhere.
// Usage: electron scripts/render-icon.mjs <in.svg> <out.png> [size]
import { readFileSync, writeFileSync } from "node:fs";
import { app, BrowserWindow } from "electron";

const [input, output, size = "1024"] = process.argv.slice(2);
const pixels = Number(size);

// No Dock icon or menu bar while it renders.
app.once("will-finish-launching", () => app.setActivationPolicy?.("accessory"));
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: pixels,
    height: pixels,
    show: false,
    transparent: true,
    frame: false,
    backgroundColor: "#00000000",
    webPreferences: { offscreen: true },
  });
  const svg = readFileSync(input, "utf8").replace(
    "<svg",
    `<svg style="display:block;width:${pixels}px;height:${pixels}px"`
  );
  await window.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`)}`
  );
  // Let filters and gradients paint before the capture.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const image = await window.webContents.capturePage({
    x: 0,
    y: 0,
    width: pixels,
    height: pixels,
  });
  writeFileSync(
    output,
    image.resize({ width: pixels, height: pixels }).toPNG()
  );
  app.quit();
});
