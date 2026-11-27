import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { FakeGitHub, FakeRun } from "./fake-gh/gh";
import { launchApp, onboard } from "./helpers";

// A routine that watches something wakes its bot only when that changed. The
// app runs the watch itself (here, a fake gh whose runs the test controls)
// on every tick, and only a change reaches the model.

const WATCH =
  "gh run list --branch main --limit 10 --json databaseId,status,conclusion";
const CHECKED =
  /^Checked at \d+:\d\d\s?[AP]M\. Last woke at \d+:\d\d\s?[AP]M\.$/u;
const SIGNED_OUT =
  /^Couldn't check at \d+:\d\d\s?[AP]M: You are not logged into any GitHub hosts/u;
const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
const CODEX_SIGNED_IN = /Signed in · sam@example\.com · plus/u;

type Message = { role: string; content?: unknown };
type Bridge = {
  ngb: { invoke: (method: string, ...args: unknown[]) => Promise<unknown> };
};
type Snapshot = {
  bots: { id: string; name: string }[];
  routines: { id: string; light?: boolean; watch?: string[] }[];
};

function invoke<T>(page: Page, method: string, ...args: unknown[]) {
  return page.evaluate(
    ([name, rest]) =>
      (globalThis as unknown as Bridge).ngb.invoke(name, ...rest),
    [method, args] as const
  ) as Promise<T>;
}

const textOf = (message: Message | undefined) =>
  typeof message?.content === "string"
    ? message.content
    : JSON.stringify(message?.content ?? "");

/** Model calls that started a run of the routine: its trigger is the newest message, before any tool. */
const wakesIn = (requests: Message[][], routine = "Watch CI") =>
  requests.filter(
    (messages) =>
      messages.at(-1)?.role === "user" &&
      textOf(messages.at(-1)).includes(
        `Your routine "${routine}" is running now`
      )
  ).length;

async function chiefOfStaff(page: Page) {
  const { bots } = await invoke<Snapshot>(page, "bootstrap");
  const bot = bots.find(({ name }) => name === "Chief of Staff");
  if (!bot) {
    throw new Error("The Chief of Staff wasn't hired.");
  }
  return bot.id;
}

/** With NGB_SCREENSHOTS set, saves the window in light and dark. */
async function shot(page: Page, name: string) {
  if (!SCREENSHOTS) {
    return;
  }
  const save = async (colorScheme: "light" | "dark") => {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: join(SCREENSHOTS, `${name}-${colorScheme}.png`),
    });
  };
  await save("light");
  await save("dark");
  await page.emulateMedia({ colorScheme: null });
}

test("a watched routine wakes the model once per change, and not at all while nothing changes", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ngb-fake-gh-"));
  const state = join(stateDir, "fake-gh.json");
  const run = (databaseId: number, conclusion: FakeRun["conclusion"]) => ({
    databaseId,
    workflowName: "CI",
    headBranch: "main",
    status: "completed" as const,
    conclusion,
  });
  const github: FakeGitHub = {
    origin: "",
    prs: [],
    checks: {},
    calls: [],
    runs: [run(41, "success")],
  };
  writeFileSync(state, JSON.stringify(github));
  const read = () => JSON.parse(readFileSync(state, "utf8")) as FakeGitHub;
  const checks = () =>
    read().calls.filter(
      ([group, action]) => group === "run" && action === "list"
    ).length;

  const { page, gateway, close } = await launchApp({
    path: [join(import.meta.dirname, "fake-gh")],
    env: { FAKE_GH_STATE: state },
  });
  try {
    await onboard(page, gateway.url);
    const botId = await chiefOfStaff(page);
    const draft = {
      botId,
      name: "Watch CI",
      instructions: "Check for news: none",
      // Every second, so a minute of ticks takes seconds.
      cron: "* * * * * *",
      watch: [WATCH],
    };
    const beforeRoutine = gateway.requests.length;
    const routine = await invoke<{ id: string }>(
      page,
      "saveRoutine",
      null,
      draft
    );

    // The first check is news (nothing seen yet); the next ten see the same runs.
    await expect.poll(checks, { timeout: 30_000 }).toBeGreaterThanOrEqual(11);
    // Stop the ticks while the test changes what GitHub says.
    await invoke(page, "saveRoutine", routine.id, { ...draft, enabled: false });
    const firstChecks = checks();
    expect(wakesIn(gateway.requests)).toBe(1);
    const firstCalls = gateway.requests.length;

    github.runs = [run(42, "failure"), run(41, "success")];
    writeFileSync(state, JSON.stringify({ ...read(), runs: github.runs }));
    await invoke(page, "saveRoutine", routine.id, { ...draft, enabled: true });
    await expect
      .poll(checks, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(firstChecks + 10);
    await invoke(page, "saveRoutine", routine.id, { ...draft, enabled: false });
    expect(wakesIn(gateway.requests)).toBe(2);
    test.info().annotations.push({
      type: "measured",
      description: `unchanged: ${firstChecks} checks, 1 wake, ${firstCalls - beforeRoutine} model calls; after one change: ${checks() - firstChecks} checks, 1 wake, ${gateway.requests.length - firstCalls} model calls`,
    });

    // Its details say when it checked and when it last woke.
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByText("Watch CI").click();
    await expect(page.getByLabel("Watch for news")).toHaveValue(WATCH);
    await expect(page.getByText(CHECKED)).toBeVisible();
    await shot(page, "routine-watch-checked");
  } finally {
    await close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a watch that can't check says why on the routine and never wakes the model", async () => {
  // No fake GitHub state: gh is signed out.
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const botId = await chiefOfStaff(page);
    const before = gateway.requests.length;
    const routine = await invoke<{ id: string }>(page, "saveRoutine", null, {
      botId,
      name: "Watch CI",
      instructions: "Check for news: none",
      cron: "* * * * * *",
      watch: [WATCH],
    });
    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByText("Couldn't check")).toBeVisible({
      timeout: 15_000,
    });
    await page.getByText("Watch CI").click();
    await expect(page.getByText(SIGNED_OUT)).toBeVisible();
    await shot(page, "routine-watch-signed-out");
    await invoke(page, "deleteRoutine", routine.id);
    expect(gateway.requests.length).toBe(before);
  } finally {
    await close();
  }
});

test("a routine's watch must only look, and a light routine runs on the light model", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);

    // The gateway's light model, set in Settings → Models.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Models" }).click();
    await page.getByLabel("Light model (optional)").fill("mock-light");
    await shot(page, "settings-light-model");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("button", { name: "Add routine" }).click();
    await page.getByLabel("Name").fill("Triage");
    await page.getByLabel("What to do").fill("Check for news: none");
    const watch = page.getByLabel("Watch for news");
    const save = page.getByRole("button", { name: "Save" });

    // Anything that would ask first can't run on its own.
    await watch.fill("curl -s https://status.example.com");
    await expect(page.getByText("would need approval to run")).toBeVisible();
    await expect(save).toBeDisabled();
    await watch.fill("gh issue list --state open --limit 50 --json number");
    await expect(page.getByText("would need approval to run")).toHaveCount(0);

    const model = page.getByLabel("Model");
    await expect(page.getByText("mock-model", { exact: true })).toBeVisible();
    await model.selectOption("light");
    await expect(page.getByText("mock-light, for quick checks.")).toBeVisible();
    await shot(page, "routine-light-model");
    await save.click();

    const { routines } = await invoke<Snapshot>(page, "bootstrap");
    const [triage] = routines;
    expect(triage).toMatchObject({
      light: true,
      watch: ["gh issue list --state open --limit 50 --json number"],
    });
    await expect(
      page.getByText("Every day at 8:00 AM · Light model")
    ).toBeVisible();

    // Run now: a real run, on the light model; the chat stays on the main one.
    const before = gateway.models.length;
    await invoke(page, "runRoutine", triage?.id);
    await expect.poll(() => wakesIn(gateway.requests, "Triage")).toBe(1);
    await expect
      .poll(() =>
        gateway.models.slice(before).every((id) => id === "mock-light")
      )
      .toBe(true);
    await page.getByTestId("composer").fill("Hello");
    await page.getByTestId("composer").press("Enter");
    await expect(
      page.getByTestId("timeline").getByText("Got it.")
    ).toBeVisible();
    expect(gateway.models.at(-1)).toBe("mock-model");
  } finally {
    await close();
  }
});

test("a light routine on a ChatGPT plan runs on the small model Codex lists, at low effort", async () => {
  const { app, page, dataDir, close } = await launchApp();
  const log = join(dataDir, "Codex", "requests.jsonl");
  const turns = () =>
    (existsSync(log) ? readFileSync(log, "utf8").split("\n") : [])
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as {
            method: string;
            params: Record<string, unknown>;
          }
      );
  try {
    // Signing in opens the browser; here it opens nothing.
    await app.evaluate(({ shell }) => {
      shell.openExternal = () => Promise.resolve();
    });
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByPlaceholder("Your name").fill("Sam");
    await page.getByRole("button", { name: "ChatGPT", exact: true }).click();
    await page.getByRole("button", { name: "Sign in with ChatGPT" }).click();
    await expect(page.getByText(CODEX_SIGNED_IN)).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Start chat" }).click();
    await expect(
      page.getByTestId("timeline").getByText("Hi! What should I start on?")
    ).toBeVisible();

    const botId = await chiefOfStaff(page);
    const routine = await invoke<{ id: string }>(page, "saveRoutine", null, {
      botId,
      name: "Triage",
      instructions: "Look for new issues.",
      cron: "0 9 * * 1",
      light: true,
    });
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByText("Triage").click();
    await expect(
      page.getByText("GPT Fake Mini at low effort, for quick checks.")
    ).toBeVisible();

    const before = turns().length;
    await invoke(page, "runRoutine", routine.id);
    await expect
      .poll(() =>
        turns()
          .slice(before)
          .some(({ method }) => method === "turn/start")
      )
      .toBe(true);
    const run = turns().slice(before);
    expect(
      run.find(({ method }) => method === "thread/start")?.params.model
    ).toBe("gpt-fake-mini");
    expect(
      run.find(({ method }) => method === "turn/start")?.params.effort
    ).toBe("low");
  } finally {
    await close();
  }
});
