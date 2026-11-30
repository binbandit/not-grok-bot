import { defineConfig } from "@playwright/test";

// Drives the built app (run `bun run e2e`, which builds first) against a scripted gateway.
export default defineConfig({
  testDir: "e2e",
  // The README's screenshots run on their own, with `just screenshots`.
  testIgnore: "screenshots.spec.ts",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
});
