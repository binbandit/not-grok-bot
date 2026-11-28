// The scripted "model" behind the token burn scenarios. Every mock speaks its
// own wire format (Chat Completions, Anthropic Messages, the Responses API, the
// fake Copilot), but they all ask this one script what the model does next, so
// a scenario plays the same on every engine and only the engine's own overhead
// differs. It sees what a real model would key on: the newest lines of the
// chat, how many tools it has called this turn, and the last tool's output.

export type BrainReply =
  | { text: string }
  | { tool: string; args: Record<string, unknown> };

export type BrainInput = {
  /** The newest lines: what the chat added since the bot last spoke, and the app's note. */
  latest: string;
  /** Tool calls the bot has made so far this turn. */
  step: number;
  /** What the last tool said, or "" before the first. */
  lastOutput: string;
};

/** The repo files a task bot changes: one greeting module per task, so tasks never conflict. */
export const GREETINGS = [1, 2, 3, 4] as const;
export const greetingTask = (n: number) =>
  `Fix greet-${n}.js so it says "Hello, ${n}!" and keep its test passing`;
const GREETING_TASK = /Fix greet-(?<n>\d+)\.js/u;
const REPORTED = /Task bot (?<name>\S+) reported "done"/u;
const CHANGED = /\[(?<name>\S+)'s work changed after you approved it/u;
const CHAT_TURN = /Chat (?<n>\d+):/u;
const GROUP_ASK = /Group (?<n>\d+):/gu;
/** A browser snapshot line for the link the browsing scenario follows. */
const DETAILS_REF = /\[(?<ref>[^\]\s]+)\][^\n]*Details/u;

/** About 60 words, like a short, useful chat answer. */
const answer = (n: number) =>
  `Here's what I'd do for #${n}: keep the release notes short, lead with the one change people will notice, and link the full changelog at the end. If you want, I can draft it now and you can trim it. I'd also ping the two people who reported the bug, since they'll want to know it's fixed.`;

const at = (plan: BrainReply[], step: number, done: BrainReply) =>
  plan[step] ?? done;

/** A task bot on its assignment: look, change, test, commit, report. */
function taskBot(n: string, step: number): BrainReply {
  const file = `src/greet-${n}.js`;
  return at(
    [
      { tool: "read_file", args: { path: "README.md" } },
      { tool: "read_file", args: { path: file } },
      { tool: "read_file", args: { path: `test/greet-${n}.test.js` } },
      {
        tool: "edit_file",
        args: { path: file, old_text: '"Hi"', new_text: `"Hello, ${n}!"` },
      },
      // The test expects the new greeting, so the first run passes.
      {
        tool: "write_file",
        args: {
          path: `test/greet-${n}.test.js`,
          content: `import { test } from "node:test";\nimport assert from "node:assert";\nimport { greet } from "../${file}";\n\ntest("greets", () => assert.equal(greet(), "Hello, ${n}!"));\n`,
        },
      },
      {
        tool: "run_command",
        args: { command: `node --test test/greet-${n}.test.js` },
      },
      { tool: "run_command", args: { command: "git add -A" } },
      {
        tool: "run_command",
        args: { command: `git commit -m 'Say hello from greet-${n}'` },
      },
      {
        tool: "report_to_chief",
        args: {
          status: "done",
          summary: `greet-${n}.js now says "Hello, ${n}!". Its test passes.`,
        },
      },
    ],
    step,
    { text: "Done." }
  );
}

/** A chief: studies its repo when it joins, queues a batch, reviews and approves what comes back. */
function chief(latest: string, step: number): BrainReply | null {
  if (latest.includes("save_repo_notes")) {
    return at(
      [
        { tool: "read_file", args: { path: "README.md" } },
        {
          tool: "save_repo_notes",
          args: {
            notes:
              "Greeting modules in src/, one node:test file each in test/. Test with `node --test`. Commit with plain messages.",
          },
        },
      ],
      step,
      { text: "Hi! What should I start on?" }
    );
  }
  if (latest.includes("Queue these tasks")) {
    const list = latest.slice(latest.indexOf("Queue these tasks"));
    return step === 0
      ? { tool: "queue_tasks", args: { list: list.split("\n\n")[0] ?? list } }
      : { text: "Queued them. I'll send a digest when the batch lands." };
  }
  const reported = REPORTED.exec(latest) ?? CHANGED.exec(latest);
  if (reported?.groups) {
    const { name } = reported.groups;
    return at(
      [
        { tool: "review_task_bot", args: { name } },
        {
          tool: "approve_task_bot",
          args: { name, risk: "low", reason: "One-line change, test passes" },
        },
      ],
      step,
      { text: `${name} is approved.` }
    );
  }
  return null;
}

/** A CI watcher's run: look at CI, and either note it's quiet or say what broke. */
function ciWatch(step: number, lastOutput: string): BrainReply {
  if (step === 0) {
    return {
      tool: "run_command",
      args: {
        command:
          "gh run list --branch main --limit 5 --json databaseId,conclusion",
      },
    };
  }
  if (lastOutput.includes("failure")) {
    return step === 1
      ? { tool: "save_routine_state", args: { state: "main red since 42" } }
      : { text: "Main is red: CI run 42 failed at Run tests." };
  }
  return at(
    [
      { tool: "save_routine_state", args: { state: "main green" } },
      { tool: "nothing_to_report", args: { checked: "CI on main" } },
    ],
    step - 1,
    { text: "" }
  );
}

/** The browsing scenario: open the page, read it, follow a link, read the price. */
function browse(step: number, lastOutput: string): BrainReply {
  if (step === 0) {
    const url = process.env.FAKE_BURN_SHOP_URL ?? "http://127.0.0.1/shop";
    return { tool: "browser_open", args: { url } };
  }
  if (step === 1) {
    return { tool: "browser_snapshot", args: {} };
  }
  const ref = DETAILS_REF.exec(lastOutput)?.groups?.ref;
  if (step === 2 && ref) {
    return { tool: "browser_click", args: { ref } };
  }
  return step <= 3
    ? { tool: "browser_snapshot", args: {} }
    : { text: "The kettle is $39 and ships tomorrow." };
}

/** A group chat: whichever ask came last, a teammate's hand-off or the human's question. */
function groupReply(latest: string): BrainReply | null {
  const handOff = latest.lastIndexOf("make that a post");
  const asks = [...latest.matchAll(GROUP_ASK)];
  const ask = asks.at(-1);
  if (handOff < 0 && !ask) {
    return null;
  }
  if (handOff > (ask?.index ?? -1)) {
    return {
      text: "Otters hold hands while they sleep so they don't drift apart. 🦦",
    };
  }
  // The first ask brings in a teammate; the rest are answered directly.
  return {
    text:
      ask?.groups?.n === "1"
        ? "Three facts: otters hold hands asleep, keep a favourite rock, and eat a quarter of their weight a day. @Writer can you make that a post?"
        : "Sure: short and friendly, with the rock fact first.",
  };
}

/** What the model does next. */
export function decide({ latest, step, lastOutput }: BrainInput): BrainReply {
  if (latest.includes("single word")) {
    return { text: "ready" };
  }
  const task = GREETING_TASK.exec(latest);
  if (task?.groups && latest.includes("assigned you this task")) {
    return taskBot(task.groups.n ?? "1", step);
  }
  const lead = chief(latest, step);
  if (lead) {
    return lead;
  }
  if (latest.includes('Your routine "Watch CI" is running now')) {
    return ciWatch(step, lastOutput);
  }
  if (latest.includes("price of the kettle")) {
    return browse(step, lastOutput);
  }
  if (latest.toLowerCase().includes("pick a drink twice")) {
    return step < 2
      ? {
          tool: "ask_user",
          args: { question: "Which one?", options: ["Tea", "Coffee"] },
        }
      : { text: "I'll wait for your pick." };
  }
  if (latest.toLowerCase().includes("pick a drink")) {
    return step === 0
      ? {
          tool: "ask_user",
          args: { question: "Which one?", options: ["Tea", "Coffee"] },
        }
      : { text: "I'll wait for your pick." };
  }
  const chat = CHAT_TURN.exec(latest);
  if (chat?.groups) {
    return { text: answer(Number(chat.groups.n)) };
  }
  const group = groupReply(latest);
  if (group) {
    return group;
  }
  if (latest.includes("just added to the team")) {
    return { text: "Hi! What should I start on?" };
  }
  return { text: "Got it." };
}

/**
 * The newest lines of a transcript the app sent as text: what follows the
 * bot's own last line ("You: …"). Engines that take the chat as text get the
 * whole chat when a thread starts, and what's new after that.
 */
export function latestOf(text: string) {
  const paragraphs = text.split("\n\n");
  const mine = paragraphs.findLastIndex((line) => line.startsWith("You: "));
  return paragraphs.slice(mine + 1).join("\n\n");
}
