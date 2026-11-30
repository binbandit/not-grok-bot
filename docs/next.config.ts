import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";

// GitHub Pages serves the site from https://binbandit.github.io/not-grok-bot/,
// so every page and asset lives under /not-grok-bot, locally too.
const basePath = "/not-grok-bot";

const config: NextConfig = {
  output: "export",
  basePath,
  reactStrictMode: true,
  // Pages has no image optimizer; screenshots are already sized for the page.
  images: { unoptimized: true },
  // Code that builds asset URLs by hand (screenshots, search, the logo) reads this.
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  // The docs are their own package; the app's lockfile one folder up isn't theirs.
  turbopack: { root: import.meta.dirname },
};

export default createMDX()(config);
