import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

const src = (path: string) => resolve(import.meta.dirname, "src", path);

// Every target imports its own code as "@/…" and the shared contract as "@/shared/…".
// "@/shared" comes first so it wins over the target's "@".
const SHARED_IMPORT = /^@\/shared\//u;
const TARGET_IMPORT = /^@\//u;
const aliases = (root: string) => [
  { find: SHARED_IMPORT, replacement: `${src("shared")}/` },
  { find: TARGET_IMPORT, replacement: `${src(root)}/` },
];

export default defineConfig({
  main: {
    resolve: { alias: aliases("main") },
  },
  preload: {
    resolve: { alias: aliases("preload") },
    // The renderer stays sandboxed, and sandboxed preloads must be CommonJS.
    build: {
      rolldownOptions: {
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    resolve: { alias: aliases("renderer/src") },
    plugins: [react(), tailwindcss()],
  },
});
