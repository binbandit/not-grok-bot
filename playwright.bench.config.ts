import { defineConfig } from "@playwright/test";

// The UI benchmark (`bun run bench`): the built app on a big seeded profile.
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.bench.ts",
  workers: 1,
  reporter: "list",
});
