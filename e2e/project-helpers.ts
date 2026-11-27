import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { FakeGitHub } from "./fake-gh/gh";

// Repos and chiefs for the project specs.

const ADD_PROJECT = /Add a project/u;
export const ASK_REPO_CHIEF = /^Ask ngb-repo-\w+ Chief$/u;
export const REPO_CHIEF = /ngb-repo-\w+ Chief/u;

/** A one-commit repo with no remote, like a fresh local project. */
export function scratchRepo() {
  const repo = mkdtempSync(join(tmpdir(), "ngb-repo-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo, encoding: "utf8" }
    );
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "demo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { repo, git };
}

/** Whether this made the folder, so the caller holds what it stands for. */
function tryMkdir(path: string) {
  try {
    mkdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A scratch repo whose origin is a bare repo standing in for GitHub, with
 * e2e/fake-gh as its `gh`. `launch` goes to launchApp; `github` reads and changes
 * what the fake GitHub says.
 */
export function githubRepo() {
  const scratch = scratchRepo();
  const origin = mkdtempSync(join(tmpdir(), "ngb-origin-"));
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  scratch.git("remote", "add", "origin", origin);
  scratch.git("push", "-q", "-u", "origin", "main");
  const state = join(origin, "fake-gh.json");
  const initial: FakeGitHub = { origin, prs: [], checks: {}, calls: [] };
  writeFileSync(state, JSON.stringify(initial));
  const read = () => JSON.parse(readFileSync(state, "utf8")) as FakeGitHub;
  /** Changes it in turn with the app's gh calls, landing whole, the way e2e/fake-gh/gh.ts does. */
  const update = (patch: (current: FakeGitHub) => void) => {
    const lock = `${state}.lock`;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (!tryMkdir(lock)) {
      Atomics.wait(pause, 0, 0, 5);
    }
    try {
      const current = read();
      patch(current);
      writeFileSync(`${state}.tmp`, JSON.stringify(current));
      renameSync(`${state}.tmp`, state);
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  };
  return {
    ...scratch,
    origin,
    /** For launchApp: the fake gh on the app's PATH, and where it keeps what GitHub says. */
    launch: {
      path: [join(import.meta.dirname, "fake-gh")],
      env: { FAKE_GH_STATE: state },
    },
    github: {
      read,
      change: update,
      /** A file's contents on origin's main. */
      onMain: (file: string) =>
        execFileSync("git", ["--git-dir", origin, "show", `main:${file}`], {
          encoding: "utf8",
        }),
    },
  };
}

/** Runs the app's regular sweep now: merges, checks, retirements and the queue. */
export const sweep = (page: Page) =>
  page.evaluate(() =>
    (
      globalThis as unknown as {
        ngb: { invoke: (method: string) => Promise<unknown> };
      }
    ).ngb.invoke("checkMerges")
  );

/** Adds a scratch repo as a project; its chief studies it, then its chat opens with a hello. */
export async function addProject(
  page: Page,
  app: ElectronApplication,
  repo: string
) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [path] });
  }, repo);
  await page.getByRole("button", { name: "New chat (⌘N)" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: ADD_PROJECT })
    .click();
  const timeline = page.getByTestId("timeline");
  // The repo's chief opens (not the Chief of Staff from onboarding) and says hi.
  await expect(page.getByTestId("composer")).toHaveAttribute(
    "placeholder",
    ASK_REPO_CHIEF
  );
  await expect(timeline.getByText("Hi! What should I start on?")).toBeVisible();
}

/** A sidebar row by the bot's exact name (previews can mention other bots). */
export const row = (page: Page, name: string) =>
  page
    .locator("[data-conversation]")
    .filter({ has: page.getByText(name, { exact: true }) });

/** Sends the open chat a message. */
export async function send(page: Page, text: string) {
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("composer").press("Enter");
}
