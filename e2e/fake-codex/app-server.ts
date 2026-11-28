import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

// A stand-in for `codex app-server`, so the e2e tests drive the ChatGPT engine
// without an account or the network. It speaks the same JSON-RPC over stdio, one
// message per line, for the methods the app uses. Shapes follow `codex
// app-server generate-ts`, trimmed to the fields that matter here. Replies follow
// a small script keyed on the latest message, like e2e/mock-gateway.ts. Every
// request the app sends is logged to $CODEX_HOME/requests.jsonl for the tests,
// and each turn's prompt as the model would get it (the thread's instructions,
// tools and history so far) to $CODEX_HOME/model.jsonl.

type Params = Record<string, unknown>;
type Incoming = {
  id?: number | string;
  method?: string;
  params?: Params;
  result?: unknown;
  error?: { message?: string };
};
type ContentItem =
  | { type: "inputText"; text: string }
  | { type: "inputImage"; imageUrl: string };
type ToolResult = { contentItems: ContentItem[]; success: boolean };
type TurnStatus = "completed" | "interrupted" | "failed";

/** What the "model" does with a message: maybe reason and call one tool, then reply. */
type Plan = {
  /** Its reasoning summary, part by part, sent when the turn asks for summaries. */
  thoughts?: string[];
  tool?: { name: string; arguments: Record<string, unknown> };
  reply: (toolOutput: string) => string;
};

const home = process.env.CODEX_HOME;
if (!home || process.argv[2] !== "app-server") {
  process.stderr.write("usage: CODEX_HOME=<dir> codex app-server\n");
  process.exit(2);
}
// Real Codex keeps its ChatGPT credentials in $CODEX_HOME/auth.json too.
const AUTH = join(home, "auth.json");
const LOG = join(home, "requests.jsonl");
const MODEL_LOG = join(home, "model.jsonl");
const ACCOUNT = { email: "sam@example.com", planType: "plus" };
/** Like real Codex, each model lists the reasoning efforts it supports. */
const EFFORTS = ["low", "medium", "high"].map((reasoningEffort) => ({
  reasoningEffort,
  description: `${reasoningEffort} effort`,
}));
const MODELS = [
  {
    id: "gpt-fake",
    displayName: "GPT Fake",
    hidden: false,
    isDefault: true,
    supportedReasoningEfforts: EFFORTS,
    defaultReasoningEffort: "medium",
  },
  {
    id: "gpt-fake-mini",
    displayName: "GPT Fake Mini",
    hidden: false,
    isDefault: false,
    supportedReasoningEfforts: EFFORTS.slice(0, 2),
    defaultReasoningEffort: "low",
  },
  {
    id: "gpt-fake-internal",
    displayName: "GPT Fake Internal",
    hidden: true,
    isDefault: false,
    supportedReasoningEfforts: EFFORTS,
    defaultReasoningEffort: "medium",
  },
];
/** How long sign-in takes, like the browser coming back from auth.openai.com. */
const SIGN_IN_MS = 300;
/** The gap between streamed words, so a turn can be interrupted mid-reply. */
const DELTA_MS = 20;
const AFTER_SPACE = /(?<= )/u;

/**
 * A turn's newest lines: what follows the bot's own last line ("You: …"). The
 * app sends the whole chat when a thread starts, and what's new after that.
 */
function latestOf(text: string) {
  const paragraphs = text.split("\n\n");
  const mine = paragraphs.findLastIndex((line) => line.startsWith("You: "));
  return paragraphs.slice(mine + 1).join("\n\n");
}

function script(latest: string): Plan {
  const text = latest.toLowerCase();
  if (text.includes("just added to the team")) {
    return { reply: () => "Hi! What should I start on?" };
  }
  if (text.includes("save a note")) {
    return {
      thoughts: [
        "**Saving the note**\n\nThe human wants oat milk on the list.",
        "**Picking a place**\n\nThe notes folder fits.",
      ],
      tool: {
        name: "write_file",
        arguments: { path: "notes/todo.txt", content: "Buy oat milk\n" },
      },
      reply: (output) => `Tool said: ${output}`,
    };
  }
  if (text.includes("coffee")) {
    return { reply: () => "Coffee it is." };
  }
  if (text.includes("pick a drink")) {
    return {
      tool: {
        name: "ask_user",
        arguments: { question: "Which one?", options: ["Tea", "Coffee"] },
      },
      // The app ends the turn after ask_user, so this never reaches the chat.
      reply: () => "Tea, probably.",
    };
  }
  return { reply: () => "Got it." };
}

const send = (message: object) =>
  process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method: string, params: object) => send({ method, params });

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${++counter}`;

/** Requests this server made of the app (dynamic tool calls), by id. */
const asked = new Map<number, (message: Incoming) => void>();
let askedId = 0;
function ask(method: string, params: object) {
  const id = askedId++;
  return new Promise<Incoming>((resolve) => {
    asked.set(id, resolve);
    send({ id, method, params });
  });
}

const isToolResult = (value: unknown): value is ToolResult =>
  typeof value === "object" &&
  value !== null &&
  "contentItems" in value &&
  Array.isArray(value.contentItems) &&
  "success" in value &&
  typeof value.success === "boolean";

async function callTool(
  at: { threadId: string; turnId: string },
  tool: NonNullable<Plan["tool"]>
): Promise<ToolResult> {
  const item = {
    type: "dynamicToolCall",
    id: nextId("call"),
    namespace: null,
    tool: tool.name,
    arguments: tool.arguments,
    status: "inProgress",
    contentItems: null,
    success: null,
  };
  notify("item/started", { ...at, item, startedAtMs: Date.now() });
  const response = await ask("item/tool/call", {
    ...at,
    callId: item.id,
    namespace: null,
    tool: tool.name,
    arguments: tool.arguments,
  });
  const result: ToolResult = isToolResult(response.result)
    ? response.result
    : {
        contentItems: [
          {
            type: "inputText",
            text: response.error?.message ?? "The tool call failed.",
          },
        ],
        success: false,
      };
  notify("item/completed", {
    ...at,
    item: {
      ...item,
      status: result.success ? "completed" : "failed",
      contentItems: result.contentItems,
      success: result.success,
    },
    completedAtMs: Date.now(),
  });
  return result;
}

/** Streams a reasoning item the way Codex does with summaries on: part by part, word by word. */
async function reason(
  at: { threadId: string; turnId: string },
  parts: string[]
) {
  const item = {
    type: "reasoning",
    id: nextId("reasoning"),
    summary: [],
    content: [],
  };
  notify("item/started", { ...at, item, startedAtMs: Date.now() });
  for (const [summaryIndex, part] of parts.entries()) {
    notify("item/reasoning/summaryPartAdded", {
      ...at,
      itemId: item.id,
      summaryIndex,
    });
    for (const word of part.split(AFTER_SPACE)) {
      // biome-ignore lint/performance/noAwaitInLoops: streams one word at a time.
      await sleep(DELTA_MS);
      notify("item/reasoning/summaryTextDelta", {
        ...at,
        itemId: item.id,
        delta: word,
        summaryIndex,
      });
    }
  }
  notify("item/completed", {
    ...at,
    item: { ...item, summary: parts },
    completedAtMs: Date.now(),
  });
}

/** FAKE_CODEX_SIGNED_IN starts signed in, for tests that need it before the app's first look. */
const signedIn = () =>
  existsSync(AUTH) || process.env.FAKE_CODEX_SIGNED_IN === "1";
/** The tokens each reply "uses", and when the plan's five-hour window resets (Unix seconds). */
const TOKENS_PER_REPLY = { input: 1200, output: 300 };
const WINDOW_RESETS_AT = Math.floor(Date.now() / 60_000 + 150) * 60;
/** Each thread's prompt so far, as Codex would send it: instructions, tools, then every turn's input and output. */
const threads = new Map<string, string[]>();
const interrupted = new Set<string>();

/** Plays one turn: optional reasoning and a tool call, then a streamed reply. */
async function play(
  threadId: string,
  turnId: string,
  input: string,
  summaries: boolean
) {
  const at = { threadId, turnId };
  const finish = (status: TurnStatus, error: string | null = null) =>
    notify("turn/completed", {
      threadId,
      turn: {
        id: turnId,
        items: [],
        status,
        error: error ? { message: error } : null,
      },
    });
  notify("turn/started", {
    threadId,
    turn: { id: turnId, items: [], status: "inProgress", error: null },
  });
  if (!signedIn()) {
    finish("failed", "You're not signed in to ChatGPT.");
    return;
  }
  const prompt = threads.get(threadId) ?? [];
  prompt.push(`user: ${input}`);
  appendFileSync(
    MODEL_LOG,
    `${JSON.stringify({ threadId, prompt: prompt.join("\n\n") })}\n`
  );
  const plan = script(latestOf(input));
  if (plan.thoughts && summaries) {
    await reason(at, plan.thoughts);
  }
  let output = "";
  if (plan.tool) {
    const result = await callTool(at, plan.tool);
    output = result.contentItems
      .map((part) => (part.type === "inputText" ? part.text : "[image]"))
      .join("\n");
    prompt.push(
      `call: ${plan.tool.name} ${JSON.stringify(plan.tool.arguments)}`,
      `result: ${output}`
    );
  }
  const reply = plan.reply(output);
  prompt.push(`assistant: ${reply}`);
  const item = {
    type: "agentMessage",
    id: nextId("msg"),
    text: "",
    phase: null,
  };
  notify("item/started", { ...at, item, startedAtMs: Date.now() });
  for (const word of reply.split(AFTER_SPACE)) {
    // biome-ignore lint/performance/noAwaitInLoops: streams one word at a time.
    await sleep(DELTA_MS);
    if (interrupted.has(turnId)) {
      finish("interrupted");
      return;
    }
    notify("item/agentMessage/delta", { ...at, itemId: item.id, delta: word });
  }
  notify("item/completed", {
    ...at,
    item: { ...item, text: reply },
    completedAtMs: Date.now(),
  });
  // Like real Codex: the thread's tokens so far, then the account's limits.
  const used = {
    totalTokens: TOKENS_PER_REPLY.input + TOKENS_PER_REPLY.output,
    inputTokens: TOKENS_PER_REPLY.input,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: TOKENS_PER_REPLY.output,
    reasoningOutputTokens: 0,
  };
  notify("thread/tokenUsage/updated", {
    ...at,
    tokenUsage: { total: used, last: used, modelContextWindow: null },
  });
  notify("account/rateLimits/updated", {
    rateLimits: {
      limitId: "codex",
      limitName: null,
      primary: {
        usedPercent: 42,
        windowDurationMins: 300,
        resetsAt: WINDOW_RESETS_AT,
      },
      secondary: null,
    },
  });
  finish("completed");
}

/**
 * With FAKE_CODEX_BRAIN, the token burn scenarios' script (e2e/burn/brain.ts)
 * plays the model, tool after tool. Each step is a model call that reads the
 * whole thread so far, logged with what it held.
 */
async function brainPlay(threadId: string, turnId: string, input: string) {
  // Node runs this file as is, so the import names the .ts file itself.
  const brain = "../burn/brain.ts";
  const { decide, latestOf: newestOf } = (await import(
    brain
  )) as typeof import("../burn/brain");
  const at = { threadId, turnId };
  notify("turn/started", {
    threadId,
    turn: { id: turnId, items: [], status: "inProgress", error: null },
  });
  const prompt = threads.get(threadId) ?? [];
  const start = prompt.push(`user: ${input}`);
  const latest = newestOf(input);
  let lastOutput = "";
  let used = 0;
  for (let step = 0; !interrupted.has(turnId); step++) {
    const reply = decide({ latest, step, lastOutput });
    const said = "text" in reply ? reply.text : JSON.stringify(reply.args);
    const output = Math.ceil(Buffer.byteLength(said) / 4);
    appendFileSync(
      MODEL_LOG,
      `${JSON.stringify({
        threadId,
        prompt: prompt.join("\n\n"),
        system: prompt[0],
        tools: prompt[1],
        history: prompt.slice(2, start).join("\n\n"),
        loop: prompt.slice(start).join("\n\n"),
        step,
        output,
      })}\n`
    );
    used += Math.ceil(prompt.join("\n\n").length / 4) + output;
    if ("text" in reply) {
      prompt.push(`assistant: ${reply.text}`);
      const item = {
        type: "agentMessage",
        id: nextId("msg"),
        text: "",
        phase: null,
      };
      notify("item/started", { ...at, item, startedAtMs: Date.now() });
      notify("item/agentMessage/delta", {
        ...at,
        itemId: item.id,
        delta: reply.text,
      });
      notify("item/completed", {
        ...at,
        item: { ...item, text: reply.text },
        completedAtMs: Date.now(),
      });
      break;
    }
    const tool = { name: reply.tool, arguments: reply.args };
    // biome-ignore lint/performance/noAwaitInLoops: one tool call at a time, like the model.
    const result = await callTool(at, tool);
    lastOutput = result.contentItems
      .map((part) => (part.type === "inputText" ? part.text : "[image]"))
      .join("\n");
    prompt.push(
      `call: ${tool.name} ${JSON.stringify(tool.arguments)}`,
      `result: ${lastOutput}`
    );
  }
  const tokens = {
    totalTokens: used,
    inputTokens: used,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
  notify("thread/tokenUsage/updated", {
    ...at,
    tokenUsage: { total: tokens, last: tokens, modelContextWindow: null },
  });
  notify("turn/completed", {
    threadId,
    turn: {
      id: turnId,
      items: [],
      status: interrupted.has(turnId) ? "interrupted" : "completed",
      error: null,
    },
  });
}

const inputText = (input: unknown) =>
  (Array.isArray(input) ? input : [])
    .map((part: unknown) =>
      typeof part === "object" &&
      part !== null &&
      "text" in part &&
      typeof part.text === "string"
        ? part.text
        : ""
    )
    .join("\n");

let initialized = false;

const handlers: Record<string, (params: Params) => unknown> = {
  initialize: () => {
    initialized = true;
    return {
      userAgent: "fake-codex/0.0.0",
      codexHome: home,
      platformFamily: "unix",
      platformOs: "macos",
    };
  },
  "account/read": () => ({
    account: signedIn()
      ? { type: "chatgpt", ...ACCOUNT, workspaceName: null }
      : null,
    userId: null,
    requiresOpenaiAuth: true,
    workspaceRouting: null,
  }),
  "account/login/start": (params) => {
    if (params.type !== "chatgpt") {
      throw new Error(
        `Only ChatGPT sign-in is faked, not ${String(params.type)}.`
      );
    }
    const loginId = nextId("login");
    setTimeout(() => {
      writeFileSync(AUTH, JSON.stringify(ACCOUNT));
      notify("account/login/completed", {
        loginId,
        success: true,
        error: null,
        onboardingEntrypoint: null,
      });
    }, SIGN_IN_MS);
    return {
      type: "chatgpt",
      loginId,
      authUrl: `https://auth.openai.com/oauth/authorize?state=${loginId}`,
    };
  },
  "model/list": () => ({ data: MODELS, nextCursor: null }),
  "thread/start": (params) => {
    const id = nextId("thread");
    threads.set(id, [
      String(params.baseInstructions ?? ""),
      JSON.stringify(params.dynamicTools ?? []),
    ]);
    return {
      thread: { id, ephemeral: params.ephemeral === true, turns: [] },
      model: params.model ?? "gpt-fake",
      modelProvider: "openai",
      cwd: params.cwd,
    };
  },
  "turn/start": (params) => {
    const { threadId } = params;
    if (typeof threadId !== "string" || !threads.has(threadId)) {
      throw new Error(`No thread ${String(threadId)}.`);
    }
    const turn = {
      id: nextId("turn"),
      items: [],
      status: "inProgress",
      error: null,
    };
    // Reasoning is summed up only when the turn asks, so the tests see the app ask.
    const summaries =
      typeof params.summary === "string" && params.summary !== "none";
    // After the response, like the real server.
    setImmediate(() =>
      process.env.FAKE_CODEX_BRAIN
        ? void brainPlay(threadId, turn.id, inputText(params.input))
        : void play(threadId, turn.id, inputText(params.input), summaries)
    );
    return { turn };
  },
  "thread/unsubscribe": (params) => {
    const loaded = threads.delete(String(params.threadId));
    return { status: loaded ? "unsubscribed" : "notLoaded" };
  },
  "turn/interrupt": (params) => {
    interrupted.add(String(params.turnId));
    return {};
  },
};

function handle(id: number | string, method: string, params: Params) {
  appendFileSync(LOG, `${JSON.stringify({ method, params })}\n`);
  const handler = handlers[method];
  if (!handler) {
    send({ id, error: { code: -32_601, message: `Unknown method ${method}` } });
    return;
  }
  if (!initialized && method !== "initialize") {
    send({ id, error: { code: -32_600, message: "Not initialized" } });
    return;
  }
  try {
    send({ id, result: handler(params) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    send({ id, error: { code: -32_600, message } });
  }
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message = JSON.parse(line) as Incoming;
    if (message.method && message.id !== undefined) {
      handle(message.id, message.method, message.params ?? {});
    } else if (!message.method && typeof message.id === "number") {
      asked.get(message.id)?.(message);
      asked.delete(message.id);
    }
  })
  .on("close", () => process.exit(0));
