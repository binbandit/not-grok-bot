import { defineConfig } from "@playwright/test";

// Drives the built app (run `bun run e2e`, which builds first) against a scripted gateway.
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
});
