import { defineConfig } from "@playwright/test";

// The README's and the docs site's screenshots (`just screenshots`): one scene of a team at work, in light and dark.
export default defineConfig({
  testDir: "e2e",
  testMatch: "screenshots.spec.ts",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
});
