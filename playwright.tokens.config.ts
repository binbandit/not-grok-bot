import { defineConfig } from "@playwright/test";

// The token burn bench (`bun run bench:tokens`): every scenario through every engine, counted.
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.tokens.ts",
  workers: 1,
  reporter: "list",
});
