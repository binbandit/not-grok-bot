import type {
  IncomingHttpHeaders,
  IncomingMessage,
  Server,
  ServerResponse,
} from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

// A tiny OpenAI-compatible gateway with scripted replies, so the e2e test is
// deterministic and free. It speaks just enough of the Chat Completions API.

/** Splits text into words that keep their trailing space, to stream them like tokens. */
const AFTER_SPACE = /(?<= )/u;
/** A task that sets a file's contents: Set README.md to "Hello". */
const SET_FILE = /Set (?<path>\S+) to "(?<content>[^"]*)"/u;
const REPORTING_BOT = /Task bot (?<name>\S+) reported "done"/u;
const REPORTING_BOTS = /Task bot (?<name>\S+) reported "done"/gu;
/** The app telling a chief that approved work changed before it merged. */
const CHANGED_BOT = /\[(?<name>\S+)'s work changed after you approved it/u;
const SEND_BACK = /send (?<name>\S+) back/iu;
/** The note the app ends each turn's latest message with: "[Now: …]". */
const TIME_NOTE = /\s*\[Now: [^\]]*\]$/u;
/** A message that only says thanks, maybe from someone in a group ("Sam: thanks!"). */
const THANKS = /^(?:[^:\n]+: )?thanks!?$/iu;
/** A line from the app (a turn's note, why it started) rather than from someone in the chat. */
const APP_NOTE = /^\[.*\]$/u;
const SENT_FROM = /^\[Sent from [^\]]+\] /u;
/** The gap between streamed words of reasoning, so "Thinking…" lasts long enough to see. */
const REASONING_DELTA_MS = 120;
/** A long Markdown answer of about 640 words, written a word every few milliseconds. */
const LONG_REPLY_WORD_MS = 10;
export const LONG_REPLY = Array.from(
  { length: 12 },
  (_, i) =>
    `### Step ${i + 1}\n\nReading the **failing test** in \`src/feature-${i}.ts\`, then checking the fix against the rest of the suite before it goes to review. The change keeps the public API the same and only touches the parser.\n\n- Update the parser\n- Add a focused test\n- Run \`bun test\` again\n\n\`\`\`ts\nexport function parse${i}(input: string) {\n  return input.trim().split("\\n");\n}\n\`\`\`\n`
).join("\n");

type Message = {
  role: string;
  content?: string | { type: string; text?: string }[] | null;
};
export type Reply =
  /**
   * `thoughts` streams first as reasoning, the way reasoning models send it.
   * `wordMs` spaces out the words, like a model writing a long answer.
   */
  | { text: string; thoughts?: string; wordMs?: number }
  /** `delayMs` holds the reply back, like a slow model. */
  | { tool: string; args: Record<string, unknown>; delayMs?: number }
  /** Several tools called at once, in one step. */
  | { calls: { tool: string; args: Record<string, unknown> }[] }
  /** Starts answering and never finishes, like a long turn. */
  | { hold: true };

/** Tools a mod in the test's home folder adds (see mods.spec.ts), and what asks for each. */
const MOD_TOOL_CALLS: [string, Reply][] = [
  ["roll the dice", { tool: "mod_dice__roll", args: { sides: 20 } }],
  ["wipe the board", { tool: "mod_dice__wipe", args: {} }],
  ["ring the bell", { tool: "mod_bell__ring", args: {} }],
  ["open the gate", { tool: "mod_gate__open", args: {} }],
];

/** The bell mod the Modder writes in mod-drafts.spec.ts: its setup leaves a mark, so the test sees when it ran. */
const BELL_MAIN = `import { writeFileSync } from "node:fs";
import { join } from "node:path";

export default function setup(ngb) {
  writeFileSync(join(ngb.dataDir, "ran.txt"), "ding");
  ngb.tool({ name: "ring", description: "Ring the bell.", run: () => "ding" });
}
`;

/** The Modder drafting mods and themes, and a teammate handing it work (see mod-drafts.spec.ts). */
function modderReply(last: string, step: number): Reply | null {
  const at = (plan: Reply[]) => plan[Math.floor(step / 2)] ?? null;
  if (last.includes("Ask the Modder for a bell mod")) {
    return step === 0
      ? {
          tool: "message_bot",
          args: { to: "Modder", message: "Write the bell mod" },
        }
      : null;
  }
  if (last.includes("Write the bell mod")) {
    return at([
      {
        tool: "write_file",
        args: {
          path: "mods/bell/mod.json",
          content: '{ "name": "Bell", "description": "Rings." }\n',
        },
      },
      {
        tool: "write_file",
        args: { path: "mods/bell/main.js", content: BELL_MAIN },
      },
      { tool: "load_mod", args: { mod: "bell" } },
    ]);
  }
  if (last.includes("Make the bell say dong")) {
    return at([
      {
        tool: "edit_file",
        args: {
          path: "mods/bell/main.js",
          old_text: '=> "ding"',
          new_text: '=> "dong"',
        },
      },
      { tool: "read_file", args: { path: "mods/bell/main.js" } },
      { tool: "load_mod", args: { mod: "bell" } },
    ]);
  }
  if (last.includes("Make the app warmer")) {
    return at([
      {
        tool: "write_file",
        args: {
          path: "theme.css",
          content: ":root { --bg: rgb(250, 240, 230); }\n",
        },
      },
      { tool: "load_mod", args: { mod: "theme.css" } },
    ]);
  }
  return null;
}

const textOf = (message: Message | undefined) =>
  typeof message?.content === "string"
    ? message.content
    : (message?.content ?? []).map((part) => part.text ?? "").join("");

/** Routine checks: one looks, notes what it saw and stays quiet; one finds news. */
function routineCheck(last: string, step: number): Reply | null {
  if (last.includes("Check for news: none")) {
    const plan: Reply[] = [
      { tool: "run_command", args: { command: "git status" } },
      { tool: "save_routine_state", args: { state: "last main run: 9912" } },
      { tool: "nothing_to_report", args: { checked: "CI on main" } },
    ];
    return plan[Math.floor(step / 2)] ?? { text: "" };
  }
  if (last.includes("Check for news: some")) {
    return step === 0
      ? { tool: "run_command", args: { command: "git status" } }
      : { text: "Main is red: the build job fails at Run tests." };
  }
  return null;
}

/** A bot loading a skill on this Mac, a file it points at, and one outside its folder, in one step (see host-skills.spec.ts). */
function hostSkillReply(last: string, step: number): Reply | null {
  if (!last.includes("Use the release notes skill")) {
    return null;
  }
  return step === 0
    ? {
        calls: [
          { tool: "read_skill", args: { name: "release-notes" } },
          {
            tool: "read_skill",
            args: { name: "release-notes", file: "references/style.md" },
          },
          {
            tool: "read_skill",
            args: { name: "release-notes", file: "../../secret.txt" },
          },
        ],
      }
    : { text: "Read the skill." };
}

/** A turn of steps, the second slow to come, so a test can pause the team in between (see always-on.spec.ts), or a skill's reads. */
function stepByStep(last: string, step: number): Reply | null {
  if (last.includes("The team was paused partway through")) {
    return { text: "Picked it back up." };
  }
  if (!last.includes("Write the notes step by step")) {
    return hostSkillReply(last, step);
  }
  const plan: Reply[] = [
    { tool: "write_file", args: { path: "one.txt", content: "one" } },
    {
      tool: "write_file",
      args: { path: "two.txt", content: "two" },
      delayMs: 1500,
    },
  ];
  return plan[Math.floor(step / 2)] ?? { text: "Wrote both." };
}

/** A token a bot found somewhere and puts in a command (see data.spec.ts). Built so no scanner flags this file. */
export const FOUND_TOKEN = ["ghp", "E2eFoundToken".padEnd(36, "x")].join("_");

/** A command that carries a credential, asked for and then denied. */
function credentialCheck(last: string, step: number): Reply | null {
  if (!last.includes("Check my GitHub login")) {
    return null;
  }
  return step === 0
    ? {
        tool: "run_command",
        args: {
          command: `curl -s -H "Authorization: Bearer ${FOUND_TOKEN}" https://api.github.com/user`,
        },
      }
    : { text: "That needs your OK, so I'll leave it." };
}

/** Test output piped in under a question with `ngb ask` (see anywhere.spec.ts). */
function pipedOutput(last: string): Reply | null {
  if (!last.includes("why does this fail?")) {
    return null;
  }
  return {
    text: last.includes("Expected: 2")
      ? "It expected 2 and got 3."
      : "There's no test output to go on.",
  };
}

/** Inspection a task bot does before it starts (see routine-checks.spec.ts); only the last one reads outside its folder. */
const LOOK_AROUND: Reply[] = [
  "node --version",
  "which -a node",
  "cat README.md",
  "ls -la",
  "git rev-list --count HEAD",
  "cat /etc/hosts",
].map((command) => ({ tool: "run_command", args: { command } }));

/** A task bot on its assignment: it writes the file, commits it (and opens a pull request if asked), and reports. */
function assignmentReply(last: string, step: number): Reply {
  const { path = "greeting.txt", content = "hi" } =
    SET_FILE.exec(last)?.groups ?? {};
  // A task that stops partway: it commits what it has and asks for a decision.
  const blocked = last.includes("get blocked");
  const plan: Reply[] = [
    // A careful task checks something first, with a command that isn't routine dev work.
    ...(last.includes("carefully")
      ? [{ tool: "run_command", args: { command: "date" } }]
      : []),
    // Like the soak's task bots: looks over the toolchain and the repo, then reads outside it.
    ...(last.includes("after a look around") ? LOOK_AROUND : []),
    { tool: "write_file", args: { path, content: `${content}\n` } },
    // Batched, as the instructions ask: each command is still approved on its own.
    {
      tool: "run_command",
      args: {
        command: `git add ${path}`,
        more_commands: [`git commit -m 'Write ${path}'`],
      },
    },
    // With a remote, the work goes up as a pull request first.
    ...(last.includes("open a pull request")
      ? [
          {
            tool: "open_pull_request",
            args: { title: `Write ${path}`, body: "Wrote it." },
          },
        ]
      : []),
    {
      tool: "report_to_chief",
      args: blocked
        ? {
            status: "blocked",
            summary: "Half done: should the notes be public?",
          }
        : { status: "done", summary: `Wrote ${path} and committed it.` },
    },
  ];
  return plan[Math.floor(step / 2)] ?? { text: "Done." };
}

/** Several task bots' reports in one turn: the chief reviews them all at once, then approves them all. */
function reviewAll(last: string, answered: number): Reply | undefined {
  const names = [...last.matchAll(REPORTING_BOTS)].map(
    (match) => match.groups?.name ?? ""
  );
  if (names.length < 2) {
    return;
  }
  const plan: Reply[] = [
    {
      calls: names.map((name) => ({ tool: "review_task_bot", args: { name } })),
    },
    {
      calls: names.map((name) => ({
        tool: "approve_task_bot",
        args: { name, risk: "low", reason: "Small, contained change" },
      })),
    },
  ];
  return plan[answered] ?? { text: `${names.join(", ")} are ready to merge.` };
}

/** A chief acting on what its task bots report, or on what the human says about one. */
function reviewReply(
  last: string,
  step: number,
  answered: number
): Reply | undefined {
  const all = reviewAll(last, answered);
  if (all) {
    return all;
  }
  // A chief reads what a task bot reports (or what changed since it approved it), rates it low risk and approves it.
  const approving = REPORTING_BOT.exec(last) ?? CHANGED_BOT.exec(last);
  if (approving) {
    const { name = "add-greeting" } = approving.groups ?? {};
    const plan: Reply[] = [
      { tool: "review_task_bot", args: { name } },
      {
        tool: "approve_task_bot",
        args: { name, risk: "low", reason: "Small, contained change" },
      },
    ];
    return plan[Math.floor(step / 2)] ?? { text: `${name} is ready to merge.` };
  }
  if (last.includes('reported "blocked"')) {
    return { text: "I'll ask Sam." };
  }
  const sendBack = SEND_BACK.exec(last);
  if (sendBack) {
    return step === 0
      ? {
          tool: "request_changes",
          args: {
            name: sendBack.groups?.name ?? "",
            feedback: "Add a line about it to the README too.",
          },
        }
      : { text: "Sent it back." };
  }
}

/** The script for repo work: chiefs studying, queueing, reviewing and merging, and task bots doing the tasks. */
function projectReply(
  last: string,
  step: number,
  answered: number
): Reply | undefined {
  // A new chief studies its repo, saves notes on it, then says hi.
  if (
    last.includes("just added to the team") &&
    last.includes("save_repo_notes")
  ) {
    const plan: Reply[] = [
      { tool: "read_file", args: { path: "README.md" } },
      {
        tool: "save_repo_notes",
        args: { notes: "A demo repo. Commit with plain messages." },
      },
    ];
    return (
      plan[Math.floor(step / 2)] ?? { text: "Hi! What should I start on?" }
    );
  }
  // The human asked a task bot to fix a merge conflict: update, take both lines, commit.
  if (last.includes("Run update_branch")) {
    const plan: Reply[] = [
      { tool: "update_branch", args: {} },
      {
        tool: "write_file",
        args: { path: "README.md", content: "Hello\nHowdy\n" },
      },
      { tool: "run_command", args: { command: "git add README.md" } },
      { tool: "run_command", args: { command: "git commit --no-edit" } },
      {
        tool: "report_to_chief",
        args: {
          status: "done",
          summary: "Merged main in and kept both greetings.",
        },
      },
    ];
    return plan[Math.floor(step / 2)] ?? { text: "Done." };
  }
  // A slow task keeps its task bot working (and its slot taken) for the whole test.
  if (last.includes("assigned you this task") && last.includes("slowly")) {
    return { hold: true };
  }
  if (last.includes("assigned you this task")) {
    return assignmentReply(last, step);
  }
  const review = reviewReply(last, step, answered);
  if (review) {
    return review;
  }
  if (last.startsWith("Queue these tasks")) {
    return step === 0
      ? { tool: "queue_tasks", args: { list: last } }
      : { text: "Queued them." };
  }
  if (last.toLowerCase().includes("merge add-greeting")) {
    return step === 0
      ? { tool: "merge_task_bot", args: { name: "add-greeting" } }
      : { text: "Merged add-greeting." };
  }
  if (last.toLowerCase().includes("spawn two task bots")) {
    const plan: Reply[] = [
      {
        tool: "spawn_task_bot",
        args: { task: 'Set README.md to "Hello"', name: "say-hello" },
      },
      {
        tool: "spawn_task_bot",
        args: { task: 'Set README.md to "Howdy"', name: "say-howdy" },
      },
    ];
    return plan[Math.floor(step / 2)] ?? { text: "Spawned both." };
  }
  if (last.toLowerCase().includes("spawn a task bot for a pull request")) {
    return step === 0
      ? {
          tool: "spawn_task_bot",
          args: {
            task: 'Set greeting.txt to "hi" and open a pull request',
            name: "add-greeting",
          },
        }
      : { text: "Spawned add-greeting." };
  }
  if (last.toLowerCase().includes("spawn a task bot that gets blocked")) {
    return step === 0
      ? {
          tool: "spawn_task_bot",
          args: {
            task: 'Set notes.txt to "half" and get blocked',
            name: "half-done",
          },
        }
      : { text: "Spawned half-done." };
  }
  if (last.toLowerCase().includes("spawn a task bot")) {
    return step === 0
      ? {
          tool: "spawn_task_bot",
          args: { task: "Add greeting.txt", name: "add-greeting" },
        }
      : { text: "Spawned add-greeting." };
  }
}

/**
 * Messages a reaction answers (see reactions.spec.ts): thanks get a 👍, and
 * in a group, one bot's joke gets a laugh from the other.
 */
function reaction(last: string, step: number): Reply | null {
  if (step > 0) {
    return null;
  }
  // The newest message of the latest turn: not the app's notes, nor where it was sent from.
  const latest =
    last
      .split("\n")
      .map((line) => line.trim())
      .findLast((line) => line && !APP_NOTE.test(line))
      ?.replace(SENT_FROM, "") ?? "";
  if (THANKS.test(latest)) {
    return { tool: "react", args: { emoji: "👍" } };
  }
  if (latest.endsWith("cheer on the Researcher")) {
    return { text: "@Researcher that otter joke made my day" };
  }
  if (latest.endsWith("otter joke made my day")) {
    return { tool: "react", args: { emoji: "😂" } };
  }
  return null;
}

/** The parts of the script that come before the rest. */
function firstReply(last: string, step: number): Reply | null {
  if (last.includes("The app closed while you were in the middle")) {
    return { text: "Back on it." };
  }
  // Several bots writing at once, for the UI benchmark (ui.bench.ts).
  if (last.includes("Stream a long reply")) {
    return { text: LONG_REPLY, wordMs: LONG_REPLY_WORD_MS };
  }
  return reaction(last, step) ?? stepByStep(last, step);
}

/** The script: what the "model" says given the conversation so far. */
function reply(messages: Message[]): Reply {
  const last = textOf(messages.findLast((message) => message.role === "user"));
  // How many tools the model has already called since the latest user turn.
  const step =
    messages.length -
    1 -
    messages.findLastIndex((message) => message.role === "user");
  // How many times the model has answered since then (a step can call several tools).
  const answered = messages
    .slice(messages.findLastIndex((message) => message.role === "user") + 1)
    .filter((message) => message.role === "assistant").length;
  const first = firstReply(last, step);
  if (first) {
    return first;
  }
  // A hand-off that keeps the teammate busy (see resume.spec.ts).
  if (last.includes("Hand this to the Researcher") && step === 0) {
    return {
      tool: "message_bot",
      args: { to: "Researcher", message: "Take your time on this one" },
    };
  }
  if (last.toLowerCase().includes("take your time")) {
    return { hold: true };
  }
  const check = routineCheck(last, step);
  if (check) {
    return check;
  }
  const forProject = projectReply(last, step, answered);
  if (forProject) {
    return forProject;
  }
  const forModder = modderReply(last, step);
  if (forModder) {
    return forModder;
  }
  if (last.includes("Recorded steps")) {
    return {
      text: "Name: Weekly report search\nDescription: Find the weekly report.\n---\n1. Open a new tab\n2. Search for the weekly report",
    };
  }
  if (last.includes("just added to the team")) {
    return { text: "Hi! What should I start on?" };
  }
  const piped = pipedOutput(last);
  if (piped) {
    return piped;
  }
  const credential = credentialCheck(last, step);
  if (credential) {
    return credential;
  }
  // Reads what the human's login shell exports (see shell-env.spec.ts); the tool's answer is echoed back.
  if (last.includes("What does my shell say?") && step === 0) {
    return {
      tool: "run_command",
      args: {
        command: "printenv NGB_E2E_GREETING",
        more_commands: ["printenv NGB_E2E_API_TOKEN"],
      },
    };
  }
  if (last.includes("Coffee")) {
    return { text: "Coffee it is." };
  }
  // Thanks between bots are delivered without waking anyone (see acknowledgements.ts).
  if (last.includes("Thank the Researcher")) {
    return step === 0
      ? { tool: "message_bot", args: { to: "Researcher", message: "Thanks!" } }
      : { text: "Thanked them." };
  }
  // Read-only work in one step: three files, then two commands (see batching.spec.ts).
  if (last.includes("Look over the notes")) {
    const plan: Reply[] = [
      {
        tool: "read_file",
        args: { path: "a.md", more_paths: ["b.md", "missing.md"] },
      },
      {
        tool: "run_command",
        args: { command: "ls", more_commands: ["cat b.md"] },
      },
    ];
    return plan[Math.floor(step / 2)] ?? { text: "Looked them over." };
  }
  // Several edits to one file in a step; the last doesn't match, and says so.
  if (last.includes("Tidy the notes")) {
    return step === 0
      ? {
          tool: "edit_file",
          args: {
            path: "a.md",
            old_text: "Alpha",
            new_text: "First",
            more_edits: [
              { old_text: "notes", new_text: "points" },
              { old_text: "Gamma", new_text: "Third" },
            ],
          },
        }
      : { text: "Tidied them." };
  }
  if (last.toLowerCase().includes("think it over")) {
    return {
      thoughts:
        "**Weighing it up**\n\nTea is gentler, but the human sounds tired. A strong cup wins.",
      text: "Coffee, after some thought.",
    };
  }
  if (last.toLowerCase().includes("plan the week")) {
    return {
      text: "## Plan\n- **Ship** the beta\n- Rest\n\n```sh\nbun test\n```",
    };
  }
  if (last.toLowerCase().includes("pick a drink")) {
    return {
      tool: "ask_user",
      args: { question: "Which one?", options: ["Tea", "Coffee"] },
    };
  }
  if (last.toLowerCase().includes("echo tool") && step === 0) {
    return { tool: "echo__echo", args: { text: "hello" } };
  }
  const modCall = MOD_TOOL_CALLS.find(([asked]) =>
    last.toLowerCase().includes(asked)
  );
  if (modCall && step === 0) {
    return modCall[1];
  }
  const lastMessage = messages.at(-1);
  if (lastMessage?.role === "tool") {
    return { text: `Tool said: ${textOf(lastMessage)}` };
  }
  return { text: "Got it." };
}

/** A test's own script for the prompt (see `script` below): its reply to this call, if the script covers it. */
function scriptedReply(
  scripts: Map<string, Reply[]>,
  messages: Message[]
): Reply | undefined {
  const at = messages.findLastIndex((message) => message.role === "user");
  const last = textOf(messages[at]);
  const plan = [...scripts].findLast(([phrase]) => last.includes(phrase))?.[1];
  if (!plan) {
    return;
  }
  const answered = messages
    .slice(at + 1)
    .filter((message) => message.role === "assistant").length;
  return plan[answered] ?? { text: "Done." };
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", created: 0, model: "mock-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** A text reply word by word: reasoning first, in reasoning_content (as DeepSeek, vLLM and LiteLLM send it), then the answer. */
async function streamText(
  response: ServerResponse,
  answer: Extract<Reply, { text: string }>
) {
  for (const word of answer.thoughts?.split(AFTER_SPACE) ?? []) {
    response.write(chunk({ role: "assistant", reasoning_content: word }));
    // biome-ignore lint/performance/noAwaitInLoops: streams one word at a time.
    await sleep(REASONING_DELTA_MS);
  }
  for (const word of answer.text.split(AFTER_SPACE)) {
    response.write(chunk({ role: "assistant", content: word }));
    if (answer.wordMs) {
      // biome-ignore lint/performance/noAwaitInLoops: streams one word at a time.
      await sleep(answer.wordMs);
    }
  }
  response.write(chunk({}, "stop"));
}

async function body(request: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of request) {
    parts.push(part as Buffer);
  }
  const raw = Buffer.concat(parts).toString("utf8");
  return {
    raw,
    ...(JSON.parse(raw || "{}") as {
      messages?: Message[];
      stream?: boolean;
      model?: string;
    }),
  };
}

export async function startMockGateway(): Promise<{
  url: string;
  server: Server;
  /** The model each chat request asked for, in order. */
  models: string[];
  /** Each request's headers, in order. */
  headers: IncomingHttpHeaders[];
  /** The messages each chat request sent, in order. */
  requests: Message[][];
  /** Each chat request's body as sent (tools included), in order. */
  bodies: string[];
  /** Holds back replies to prompts that mention `phrase` until the returned function is called. */
  pause: (phrase: string) => () => void;
  /**
   * Scripts the model for a test of its own: its replies to a prompt that
   * mentions `phrase`, one per call in turn, ahead of the built-in script.
   * End the plan on a text reply, which ends the turn.
   */
  script: (phrase: string, plan: Reply[]) => void;
}> {
  const models: string[] = [];
  const headers: IncomingHttpHeaders[] = [];
  const requests: Message[][] = [];
  const bodies: string[] = [];
  const paused = new Map<string, Promise<void>>();
  const scripts = new Map<string, Reply[]>();
  const server = createServer(async (request, response) => {
    headers.push(request.headers);
    if (request.url?.endsWith("/models")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
      return;
    }
    const { raw, messages = [], stream, model } = await body(request);
    models.push(model ?? "");
    requests.push(messages);
    bodies.push(raw);
    // History merges the human's messages into one turn, so only its newest
    // line counts, before the app's note on the time.
    if (
      textOf(messages.at(-1))
        .replace(TIME_NOTE, "")
        .trim()
        .endsWith("Echo my key")
    ) {
      // Like a gateway that quotes the key it refused, with no shape to spot it by.
      const key = (request.headers.authorization ?? "").replace("Bearer ", "");
      response.writeHead(401, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { message: `Key ${key} isn't valid here.` } })
      );
      return;
    }
    if (textOf(messages.at(-1)).includes("fail this turn")) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { message: "Mock gateway refused this" } })
      );
      return;
    }
    const asked = textOf(
      messages.findLast((message) => message.role === "user")
    );
    await [...paused].find(([phrase]) => asked.includes(phrase))?.[1];
    if (asked.toLowerCase().includes("rate limit me")) {
      // Like OpenRouter's free tier. The short retry-after-ms keeps the AI SDK's retries quick.
      response.writeHead(429, {
        "content-type": "application/json",
        "retry-after-ms": "10",
      });
      response.end(
        JSON.stringify({
          error: {
            message: "Rate limit exceeded: free-models-per-min.",
            code: 429,
          },
        })
      );
      return;
    }
    const answer = textOf(messages.at(-1)).includes("single word")
      ? { text: "ready" }
      : (scriptedReply(scripts, messages) ?? reply(messages));
    if (!stream) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "text" in answer ? answer.text : "",
              },
              finish_reason: "stop",
            },
          ],
        })
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    if ("hold" in answer) {
      response.write(chunk({ role: "assistant", content: "Working on it" }));
      return;
    }
    if ("text" in answer) {
      await streamText(response, answer);
    } else if ("calls" in answer) {
      response.write(
        chunk({
          role: "assistant",
          tool_calls: answer.calls.map((call, index) => ({
            index,
            id: `call_${index + 1}`,
            type: "function",
            function: { name: call.tool, arguments: JSON.stringify(call.args) },
          })),
        })
      );
      response.write(chunk({}, "tool_calls"));
    } else {
      await sleep(answer.delayMs ?? 0);
      response.write(
        chunk({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: {
                name: answer.tool,
                arguments: JSON.stringify(answer.args),
              },
            },
          ],
        })
      );
      response.write(chunk({}, "tool_calls"));
    }
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    server,
    models,
    headers,
    requests,
    bodies,
    script(phrase, plan) {
      scripts.set(phrase, plan);
    },
    pause(phrase) {
      const { promise, resolve } = Promise.withResolvers<void>();
      paused.set(phrase, promise);
      return () => {
        paused.delete(phrase);
        resolve();
      };
    },
  };
}
