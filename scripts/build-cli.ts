import { chmod, copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build, file } from "bun";

// Builds the `ngb` command into out/cli: one self-contained ngb.mjs (it runs
// outside the app's asar, with no node_modules) and the launcher beside it.
// electron-builder copies the folder into the app's Resources.

const root = join(import.meta.dir, "..");
const { version } = (await file(join(root, "package.json")).json()) as {
  version: string;
};
const outDir = join(root, "out", "cli");
await mkdir(outDir, { recursive: true });

const result = await build({
  entrypoints: [join(root, "src", "cli", "index.ts")],
  outdir: outDir,
  naming: "ngb.mjs",
  target: "node",
  format: "esm",
  tsconfig: join(root, "tsconfig.cli.json"),
  define: { "process.env.NGB_VERSION": JSON.stringify(version) },
});
if (!result.success) {
  for (const message of result.logs) {
    console.error(message);
  }
  process.exit(1);
}
await copyFile(join(root, "src", "cli", "ngb"), join(outDir, "ngb"));
await chmod(join(outDir, "ngb"), 0o755);
