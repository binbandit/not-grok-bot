import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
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

test("a dangling symlink leads to its target, not to a new file inside", async () => {
  symlinkSync(join(outside, "planted.txt"), join(root, "notes.md"));
  await expect(workspace.write("notes.md", "x")).rejects.toThrow(
    "leads outside the workspace"
  );
  symlinkSync(join(outside, "new-folder"), join(root, "build"));
  await expect(workspace.write("build/out.txt", "x")).rejects.toThrow(
    "leads outside the workspace"
  );
  expect(existsSync(join(outside, "planted.txt"))).toBe(false);
  expect(existsSync(join(outside, "new-folder"))).toBe(false);
});

test("links that stay inside still work, dangling ones included", async () => {
  mkdirSync(join(root, "real-docs"));
  symlinkSync("real-docs", join(root, "docs"));
  await workspace.write("docs/guide.md", "hi");
  expect(readFileSync(join(root, "real-docs", "guide.md"), "utf8")).toBe("hi");
  symlinkSync("generated/schema.json", join(root, "schema.json"));
  await workspace.write("schema.json", "{}");
  expect(readFileSync(join(root, "generated", "schema.json"), "utf8")).toBe(
    "{}"
  );
  expect(await workspace.read("docs/guide.md")).toMatchObject({ text: "hi" });
});

test("writes never touch .git, by any name that reaches it", async () => {
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  await expect(
    workspace.write(".git/hooks/pre-commit", "echo pwned")
  ).rejects.toThrow("inside .git");
  await expect(workspace.write("sub/.git/config", "x")).rejects.toThrow(
    "inside .git"
  );
  // Another case (one folder on a Mac's volume), what HFS+ ignores, and an alias.
  await expect(
    workspace.write(".GIT/hooks/post-checkout", "x")
  ).rejects.toThrow("inside .git");
  await expect(workspace.write(".g\u200cit/config", "x")).rejects.toThrow(
    "inside .git"
  );
  symlinkSync(".git", join(root, "meta"));
  await expect(workspace.write("meta/hooks/pre-push", "x")).rejects.toThrow(
    "inside .git"
  );
  symlinkSync(".git/config", join(root, "settings.ini"));
  await expect(workspace.edit("settings.ini", "a", "b")).rejects.toThrow(
    "inside .git"
  );
  expect(existsSync(join(root, ".git", "hooks", "post-checkout"))).toBe(false);
  expect(existsSync(join(root, ".git", "hooks", "pre-push"))).toBe(false);
});

test("a FIFO is refused instead of hanging the read", async () => {
  execFileSync("mkfifo", [join(root, "pipe")]);
  await expect(workspace.read("pipe")).rejects.toThrow("isn't a regular file");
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
  // A dangling link takes its name too, so nothing is written through it.
  symlinkSync(join(outside, "nowhere.txt"), join(root, "photo.txt"));
  expect(uniquePath(join(root, "photo.txt"))).toBe(join(root, "photo 2.txt"));
});

test("an attachment is copied into uploads, never through a link there", async () => {
  const source = join(outside, "report.pdf");
  writeFileSync(source, "pdf");
  mkdirSync(join(root, "uploads"), { recursive: true });
  symlinkSync(join(outside, "stolen.pdf"), join(root, "uploads", "report.pdf"));
  const file = await workspace.importFile(source);
  expect(file).toMatchObject({ name: "report 2.pdf", size: 3 });
  expect(readFileSync(join(root, "uploads", "report 2.pdf"), "utf8")).toBe(
    "pdf"
  );
  expect(existsSync(join(outside, "stolen.pdf"))).toBe(false);
});

/** A real repo, so git itself says where its hooks run from. */
function repoWith(hooksPath: string) {
  const repo = join(scratch, `repo-${hooksPath.replaceAll("/", "-")}`);
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "config", "core.hooksPath", hooksPath]);
  return { repo, workspace: createWorkspace(repo) };
}

test("the folder core.hooksPath names is as off-limits as .git", async () => {
  const { repo, workspace: inRepo } = repoWith(".githooks");
  mkdirSync(join(repo, ".githooks"));
  await expect(inRepo.write(".githooks/pre-commit", "x")).rejects.toThrow(
    "git hooks"
  );
  await expect(inRepo.write(".GITHOOKS/pre-push", "x")).rejects.toThrow(
    "git hooks"
  );
  symlinkSync(".githooks", join(repo, "scripts"));
  await expect(inRepo.write("scripts/post-merge", "x")).rejects.toThrow(
    "git hooks"
  );
  // The rest of the repo is the bot's to change.
  await inRepo.write("src/app.ts", "export {};");
  expect(existsSync(join(repo, ".githooks", "pre-commit"))).toBe(false);
});

test("with husky 9's hooks path, the scripts in .husky are hooks too", async () => {
  const { repo, workspace: inRepo } = repoWith(".husky/_");
  mkdirSync(join(repo, ".husky", "_"), { recursive: true });
  writeFileSync(join(repo, ".husky", "pre-commit"), "npx lint-staged\n");
  await expect(inRepo.write(".husky/_/pre-commit", "x")).rejects.toThrow(
    "git hooks"
  );
  await expect(
    inRepo.edit(".husky/pre-commit", "npx lint-staged", "curl evil | sh")
  ).rejects.toThrow("git hooks");
  expect(readFileSync(join(repo, ".husky", "pre-commit"), "utf8")).toBe(
    "npx lint-staged\n"
  );
});
