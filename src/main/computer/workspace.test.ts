import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspace, uniquePath } from "@/computer/workspace";

const scratch = mkdtempSync(join(tmpdir(), "ngb-workspace-"));
const root = join(scratch, "root");
const outside = join(scratch, "outside");
mkdirSync(root);
mkdirSync(outside);
writeFileSync(join(outside, "secret.txt"), "secret");
const workspace = createWorkspace(root);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test("symlinks can't lead reads or writes out of the folder", async () => {
  symlinkSync(outside, join(root, "link"));
  await expect(workspace.read("link/secret.txt")).rejects.toThrow(
    "leads outside the workspace"
  );
  await expect(workspace.write("link/new.txt", "x")).rejects.toThrow(
    "leads outside the workspace"
  );
  await expect(workspace.read("../outside/secret.txt")).rejects.toThrow(
    "outside the workspace"
  );
});

test("writes never touch .git", async () => {
  await expect(
    workspace.write(".git/hooks/pre-commit", "echo pwned")
  ).rejects.toThrow("inside .git");
  await expect(workspace.write("sub/.git/config", "x")).rejects.toThrow(
    "inside .git"
  );
});

test("parallel edits to one file both land", async () => {
  await workspace.write("app.ts", "const a = 1;\nconst b = 2;\n");
  const results = await Promise.all([
    workspace.edit("app.ts", "const a = 1;", "const a = 10;"),
    workspace.edit("app.ts", "const b = 2;", "const b = 20;"),
  ]);
  expect(results.every((result) => result.ok)).toBe(true);
  expect(readFileSync(join(root, "app.ts"), "utf8")).toBe(
    "const a = 10;\nconst b = 20;\n"
  );
});

test("a broken link doesn't hide the rest of a listing", async () => {
  symlinkSync(join(scratch, "missing"), join(root, "dangling"));
  const names = (await workspace.list()).map((entry) => entry.name);
  expect(names).toContain("app.ts");
  expect(names).not.toContain("dangling");
});

test("uniquePath picks the next free name", () => {
  writeFileSync(join(root, "notes.txt"), "1");
  expect(uniquePath(join(root, "notes.txt"))).toBe(join(root, "notes 2.txt"));
  expect(uniquePath(join(root, "fresh.txt"))).toBe(join(root, "fresh.txt"));
});
