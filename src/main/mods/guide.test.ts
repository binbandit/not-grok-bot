import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildGuide, CSS_VARIABLE_ROLES, cssVariables } from "@/mods/guide";

const appStyles = readFileSync(
  join(import.meta.dirname, "../../renderer/src/styles.css"),
  "utf8"
);

test("the color tokens come from the app's stylesheet, light and dark", () => {
  const variables = cssVariables(`
    :root { --bg: #fff; --text: #111; --chat-scale: 1; }
    @media (prefers-color-scheme: dark) { :root { --bg: #000; } }
  `);
  expect(variables).toEqual([
    { name: "--bg", light: "#fff", dark: "#000" },
    { name: "--text", light: "#111", dark: null },
    { name: "--chat-scale", light: "1", dark: null },
  ]);
});

test("every color token the app defines is explained in the guide", () => {
  const names = cssVariables(appStyles).map(({ name }) => name);
  expect(names).toContain("--bubble-user");
  expect(names.filter((name) => !CSS_VARIABLE_ROLES[name])).toEqual([]);
  const guide = buildGuide({
    version: "1.2.3",
    node: "24.0.0",
    home: "/Users/sam/.config/not-grok-bot",
    cssVariables: cssVariables(appStyles),
  });
  expect(guide).toContain("Edits here are overwritten.");
  expect(guide).toContain("| `--bubble-user` | your message bubbles |");
  expect(guide).toContain("mod_dice__roll");
  expect(guide).toContain("- `sidebar.bottom`: under the chat list");
  expect(guide).toContain("- `message.bot`: a bot's message bubble");
});
