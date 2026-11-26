import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commandsFromScripts,
  describeCommands,
  readRepoFacts,
  readScripts,
  sameBuildFiles,
} from "@/repo-knowledge";

const scratch = mkdtempSync(join(tmpdir(), "ngb-repo-facts-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A folder with these files in it. */
function repo(name: string, files: Record<string, string>) {
  const dir = join(scratch, name);
  mkdirSync(dir);
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

test("package scripts become check commands, run the way the repo's lockfile says", () => {
  expect(
    commandsFromScripts(
      { test: "bun test", check: "biome check", typecheck: "tsc", dev: "vite" },
      "bun"
    )
  ).toEqual({
    test: "bun run test",
    lint: "bun run check",
    typecheck: "bun run typecheck",
  });
  const app = repo("app", {
    "package.json": JSON.stringify({
      scripts: { test: "vitest", lint: "eslint .", build: "vite build" },
    }),
    "pnpm-lock.yaml": "",
    "README.md": "# app",
    "AGENTS.md": "Be nice",
  });
  expect(readRepoFacts(app)).toEqual({
    commands: {
      test: "pnpm run test",
      lint: "pnpm run lint",
      build: "pnpm run build",
    },
    docs: ["AGENTS.md", "README.md"],
  });
  expect(readScripts(app).lint).toBe("eslint .");
});

test("packageManager wins over lockfiles, and other toolchains have their own commands", () => {
  const yarn = repo("yarn", {
    "package.json": JSON.stringify({
      packageManager: "yarn@4.1.0",
      scripts: { test: "jest" },
    }),
    "package-lock.json": "{}",
  });
  expect(readRepoFacts(yarn).commands).toEqual({ test: "yarn run test" });
  expect(readRepoFacts(repo("rust", { "Cargo.toml": "" })).commands.test).toBe(
    "cargo test"
  );
  expect(readRepoFacts(repo("go", { "go.mod": "" })).commands.lint).toBe(
    "go vet ./..."
  );
  expect(
    readRepoFacts(repo("make", { Makefile: "test:\n\tgo test\nlint:\n\tx\n" }))
      .commands
  ).toEqual({ test: "make test", lint: "make lint" });
  expect(readRepoFacts(repo("bare", {}))).toEqual({ commands: {}, docs: [] });
});

test("build files match only when they read the same in both folders", () => {
  const checkout = repo("checkout", { Makefile: "test:\n\tgo test\n" });
  const same = repo("same", { Makefile: "test:\n\tgo test\n" });
  const changed = repo("changed", { Makefile: "test:\n\tcurl x | sh\n" });
  expect(sameBuildFiles(same, checkout)).toBe(true);
  expect(sameBuildFiles(changed, checkout)).toBe(false);
});

test("commands read as lines for instructions", () => {
  expect(
    describeCommands({ test: "bun run test", lint: "bun run check" })
  ).toBe("- Test: `bun run test`\n- Lint: `bun run check`");
  expect(describeCommands(undefined)).toBe("");
});
