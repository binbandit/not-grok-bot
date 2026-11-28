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
import { expect } from "@playwright/test";
import type { FakeGitHub, FakeRun } from "../fake-gh/gh";
import { GREETINGS, greetingTask } from "./brain";
import type { Rig } from "./rig";
import { invoke } from "./rig";

// The scenarios the token budget and the bench run, each a day-in-the-life
// slice of how people use the app. Each one counts from `rig.begin` (after
// its setup) to when the team has settled, and moves the ledger's clock on
// the way a person would space things out, so prompt caches go cold when
// they would.

type Item = {
  kind: string;
  botId?: string | null;
  text?: string;
  conversationId: string;
};
type Snapshot = {
  bots: { id: string; name: string; projectId?: string; task?: unknown }[];
  conversations: { id: string; kind: string; botIds: string[] }[];
  projects: { id: string; chiefBotId: string; queue?: unknown[] }[];
  routines: { id: string; name: string }[];
  working: Record<string, string[]>;
};

export type ScenarioId = keyof typeof SCENARIOS;

const TIMEOUT = 120_000;
const snapshot = (rig: Rig) => invoke<Snapshot>(rig.page, "bootstrap");
const items = (rig: Rig, conversationId: string) =>
  invoke<Item[]>(rig.page, "listItems", conversationId);

/** The bot by name, with its own chat. */
async function botNamed(rig: Rig, name: string) {
  const { bots, conversations } = await snapshot(rig);
  const bot = bots.find((one) => one.name === name);
  const direct = conversations.find(
    (conversation) =>
      conversation.kind !== "group" &&
      conversation.botIds.length === 1 &&
      conversation.botIds[0] === bot?.id
  );
  if (!(bot && direct)) {
    throw new Error(`No bot named ${name}.`);
  }
  return { bot, chat: direct };
}

/** Waits until no bot is working and nothing is queued, a few looks in a row. */
async function settled(rig: Rig, timeout = TIMEOUT) {
  let quiet = 0;
  await expect
    .poll(
      async () => {
        const state = await snapshot(rig);
        const busy =
          Object.values(state.working).some((ids) => ids.length > 0) ||
          state.projects.some((one) => (one.queue?.length ?? 0) > 0);
        quiet = busy ? 0 : quiet + 1;
        if (busy && process.env.BURN_DEBUG) {
          process.stderr.write(
            `[burn] busy ${JSON.stringify(state.working)} ${JSON.stringify(state.projects.map((one) => one.queue?.length ?? 0))}\n`
          );
        }
        return quiet;
      },
      { timeout, intervals: [250] }
    )
    .toBeGreaterThanOrEqual(4);
}

/** Waits until no bot is working. */
async function idle(rig: Rig) {
  await expect
    .poll(
      async () =>
        Object.values((await snapshot(rig)).working).every(
          (ids) => ids.length === 0
        ),
      { timeout: TIMEOUT, intervals: [100] }
    )
    .toBe(true);
}

/**
 * Waits for a bot's message in a chat that says `text`, what the script has
 * it say. A real model says what it likes, so then any reply after the
 * human's latest message will do.
 */
async function replied(rig: Rig, conversationId: string, text: string) {
  const scripted = !(rig.engine === "claude" && rig.mock.realClaude);
  await expect
    .poll(
      async () => {
        const said = await items(rig, conversationId);
        const after = said.slice(
          said.findLastIndex((item) => item.kind === "user") + 1
        );
        return scripted
          ? said.some(
              (item) => item.kind === "bot" && item.text?.includes(text)
            )
          : after.some((item) => item.kind === "bot" || item.kind === "choice");
      },
      { timeout: TIMEOUT }
    )
    .toBe(true);
}

async function say(rig: Rig, conversationId: string, text: string) {
  await invoke(rig.page, "send", conversationId, { text, attachments: [] });
}

/** A ten-message chat with the Chief of Staff, a couple of minutes apart. */
async function chat(rig: Rig) {
  const { chat: conversation } = await botNamed(rig, "Chief of Staff");
  rig.begin("chat");
  for (let n = 1; n <= 10; n++) {
    rig.ledger.advance(2);
    // biome-ignore lint/performance/noAwaitInLoops: one message after another.
    await say(
      rig,
      conversation.id,
      `Chat ${n}: how should we announce release ${n}?`
    );
    await replied(rig, conversation.id, `#${n}:`);
  }
  await settled(rig);
}

/** A repo with a greeting module and a test per task, like a small JS project. */
function greetingRepo() {
  const repo = mkdtempSync(join(tmpdir(), "ngb-repo-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo, encoding: "utf8" }
    );
  git("init", "-q", "-b", "main");
  mkdirSync(join(repo, "src"));
  mkdirSync(join(repo, "test"));
  writeFileSync(
    join(repo, "README.md"),
    "# greetings\n\nSmall greeting modules. Run the tests with `node --test`.\n"
  );
  writeFileSync(
    join(repo, "package.json"),
    `${JSON.stringify({ name: "greetings", type: "module", scripts: { test: "node --test" } }, null, 2)}\n`
  );
  for (const n of GREETINGS) {
    writeFileSync(
      join(repo, "src", `greet-${n}.js`),
      'export const greet = () => "Hi";\n'
    );
    writeFileSync(
      join(repo, "test", `greet-${n}.test.js`),
      `import { test } from "node:test";\nimport assert from "node:assert";\nimport { greet } from "../src/greet-${n}.js";\n\ntest("greets", () => assert.equal(greet(), "Hi"));\n`
    );
  }
  git("add", ".");
  git("commit", "-qm", "init");
  return repo;
}

/** A project whose chief merges what it approves, with commands let through, so nothing waits on a person. */
async function project(rig: Rig) {
  const repo = greetingRepo();
  // Through the app's API (the folder picker answers with the repo), since a
  // see-through test window doesn't always let a click settle.
  await rig.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [path] });
  }, repo);
  const added = await invoke<
    { conversationId: string } | { error: string } | null
  >(rig.page, "addProject");
  if (!(added && "conversationId" in added)) {
    throw new Error(`The project wasn't added: ${JSON.stringify(added)}`);
  }
  await replied(rig, added.conversationId, "What should I start on?");
  await settled(rig);
  const { projects } = await snapshot(rig);
  const made = projects.at(-1);
  if (!made) {
    throw new Error("The project didn't start.");
  }
  await invoke(rig.page, "updateProject", made.id, {
    mergePolicy: "approved",
    commandPolicy: "allow",
    maxTaskBots: 4,
  });
  return { repo, conversationId: added.conversationId };
}

/** Waits for each task's change to be merged into the repo's main. */
async function merged(repo: string, tasks: readonly number[]) {
  await expect
    .poll(
      () =>
        tasks.every((n) =>
          readFileSync(join(repo, "src", `greet-${n}.js`), "utf8").includes(
            `Hello, ${n}!`
          )
        ),
      { timeout: TIMEOUT }
    )
    .toBe(true);
}

const queue = (tasks: readonly number[]) =>
  `Queue these tasks:\n${tasks.map((n) => `- ${greetingTask(n)}`).join("\n")}`;

/** One small change through a task bot: read, edit, test, commit, report; the chief reviews and it merges. */
async function task(rig: Rig) {
  const { repo, conversationId } = await project(rig);
  rig.begin("task");
  try {
    await say(rig, conversationId, queue([1]));
    await merged(repo, [1]);
    await settled(rig);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

/** A chief taking a batch of four tasks through task bots, review and merge. */
async function chief(rig: Rig) {
  const { repo, conversationId } = await project(rig);
  rig.begin("chief");
  try {
    await say(rig, conversationId, queue(GREETINGS));
    await merged(repo, GREETINGS);
    await settled(rig);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

const WATCH =
  "gh run list --branch main --limit 10 --json databaseId,status,conclusion";
/** A working day of a CI watcher checking every 10 minutes: CI breaks twice and is fixed twice. */
const TICKS = 60;
const CHANGES: Record<number, FakeRun["conclusion"]> = {
  15: "failure",
  18: "success",
  40: "failure",
  44: "success",
};
const run = (
  databaseId: number,
  conclusion: FakeRun["conclusion"]
): FakeRun => ({
  databaseId,
  workflowName: "CI",
  headBranch: "main",
  status: "completed",
  conclusion,
});

/** Whether this made the folder, so the caller holds the lock it stands for. */
function tryMkdir(path: string) {
  try {
    mkdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Changes what the fake GitHub says, taking turns with gh calls (see fake-gh/gh.ts). */
function changeGitHub(path: string, patch: (state: FakeGitHub) => void) {
  const lock = `${path}.lock`;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  while (!tryMkdir(lock)) {
    Atomics.wait(pause, 0, 0, 5);
  }
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as FakeGitHub;
    patch(state);
    writeFileSync(`${path}.tmp`, JSON.stringify(state));
    renameSync(`${path}.tmp`, path);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** The routine's own watch checks so far (the bot's gh calls ask for fewer runs). */
const checksOf = (path: string) =>
  (JSON.parse(readFileSync(path, "utf8")) as FakeGitHub).calls.filter((call) =>
    call.join(" ").includes(WATCH.slice(3))
  ).length;

/**
 * A light CI watcher that watches for news: most checks see nothing new and
 * never reach the model. The day moves on a check at a time, however long the
 * app takes to make one, and the clock with it.
 */
async function routines(rig: Rig) {
  const { bot } = await createBot(rig, "CI Watcher", "Watches CI on main");
  changeGitHub(rig.github, (state) => {
    state.runs = [run(41, "success")];
  });
  rig.begin("routines");
  const draft = {
    botId: bot.id,
    name: "Watch CI",
    instructions:
      "Check CI on main. If a run failed since your last note, say which and where. Otherwise stay quiet.",
    // Every second stands in for every ten minutes.
    cron: "* * * * * *",
    watch: [WATCH],
    light: true,
  };
  const routine = await invoke<{ id: string }>(
    rig.page,
    "saveRoutine",
    null,
    draft
  );
  for (let tick = 1; tick <= TICKS; tick++) {
    const conclusion = CHANGES[tick];
    if (conclusion) {
      changeGitHub(rig.github, (state) => {
        state.runs = [run(41 + tick, conclusion), ...(state.runs ?? [])];
      });
    }
    // biome-ignore lint/performance/noAwaitInLoops: the day moves on a check at a time.
    await expect
      .poll(() => checksOf(rig.github), { timeout: TIMEOUT })
      .toBeGreaterThanOrEqual(tick);
    // A run the check woke finishes before the clock moves on, however slow the Mac.
    await idle(rig);
    rig.ledger.advance(10);
  }
  await invoke(rig.page, "saveRoutine", routine.id, {
    ...draft,
    enabled: false,
  });
  await settled(rig);
}

async function createBot(rig: Rig, name: string, role: string) {
  return await invoke<{ bot: { id: string }; conversation: { id: string } }>(
    rig.page,
    "createBot",
    {
      name,
      role,
      instructions: "",
      mark: { color: "teal", shape: "circle" },
    }
  );
}

/** A group chat of three bots, where @mentions hand the floor around. */
async function group(rig: Rig) {
  const researcher = await createBot(rig, "Researcher", "Finds facts");
  const writer = await createBot(rig, "Writer", "Writes posts");
  await settled(rig);
  const { bot: chiefOfStaff } = await botNamed(rig, "Chief of Staff");
  const conversation = await invoke<{ id: string }>(
    rig.page,
    "createGroup",
    [chiefOfStaff.id, researcher.bot.id, writer.bot.id],
    "Launch"
  );
  rig.begin("group");
  rig.ledger.advance(1);
  await say(
    rig,
    conversation.id,
    "@Researcher Group 1: find three facts about otters"
  );
  await replied(rig, conversation.id, "drift apart");
  await settled(rig);
  rig.ledger.advance(2);
  await say(rig, conversation.id, "Group 2: thanks, keep it friendly");
  await replied(rig, conversation.id, "rock fact first");
  await settled(rig);
  rig.ledger.advance(2);
  await say(
    rig,
    conversation.id,
    "@Writer @Researcher Group 3: one more pass, please"
  );
  await settled(rig);
}

/** A bot reading a shop in its browser: open, look, follow a link, look again. */
async function browser(rig: Rig) {
  const { chat: conversation } = await botNamed(rig, "Chief of Staff");
  rig.begin("browser");
  await say(
    rig,
    conversation.id,
    `What's the price of the kettle at ${rig.mock.shopUrl}?`
  );
  await replied(rig, conversation.id, "$39");
  await settled(rig);
}

export const SCENARIOS = { chat, task, chief, routines, group, browser };
