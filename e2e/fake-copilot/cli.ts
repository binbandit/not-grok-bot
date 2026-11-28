import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// A stand-in for the GitHub Copilot CLI, so the e2e tests drive the Copilot
// engine without an account or the network. `copilot login` signs in as a fake
// user; `copilot --headless --stdio` speaks the JSON-RPC the Copilot SDK uses
// (Content-Length framed, like LSP), for the methods the app uses. Shapes follow
// traffic recorded between the SDK and Copilot CLI 1.0.116, trimmed to the
// fields that matter here. Replies follow a small script keyed on the latest
// message, like e2e/mock-gateway.ts. Every request the app sends is logged to
// $COPILOT_HOME/requests.jsonl, every launch to launches.jsonl, and each turn's
// prompt as the model would get it (the session's system message, tools and
// history so far) to model.jsonl.

type Params = Record<string, unknown>;
type Incoming = {
  id?: number | string;
  method?: string;
  params?: Params;
};
type ToolCall = { name: string; arguments: Params };
/** What the "model" does with a message: maybe reason and call one tool, then reply. */
type Plan = {
  thoughts?: string[];
  tool?: ToolCall;
  reply: (toolOutput: string) => string;
  /** The gap between streamed words; long enough in some plans to stop mid-reply. */
  delayMs?: number;
  /** Fails the request the way Copilot reports it, instead of replying. */
  error?: Params;
};

const home = process.env.COPILOT_HOME;
if (!home) {
  process.stderr.write("fake copilot: COPILOT_HOME is required\n");
  process.exit(2);
}
// Real Copilot keeps a keychain-free sign-in in its home's config too.
const LOGIN = join(home, "login.json");
const LOG = join(home, "requests.jsonl");
const LAUNCHES = join(home, "launches.jsonl");
const MODEL_LOG = join(home, "model.jsonl");
const USER = "sam-hub";
const DELTA_MS = 15;
const AFTER_SPACE = /(?<= )/u;

appendFileSync(
  LAUNCHES,
  `${JSON.stringify({
    args: process.argv.slice(2),
    keychainOff: process.env.COPILOT_DISABLE_KEYTAR === "1",
    tokenInEnv: Boolean(
      process.env.COPILOT_GITHUB_TOKEN ||
        process.env.GH_TOKEN ||
        process.env.GITHUB_TOKEN
    ),
  })}\n`
);

if (process.argv[2] === "login") {
  // Without the keychain off, real Copilot saves the login where an "empty"
  // mode runtime can't read it, so the fake only signs in this way.
  if (process.env.COPILOT_DISABLE_KEYTAR !== "1") {
    process.stderr.write("fake copilot: login went to the keychain\n");
    process.exit(1);
  }
  writeFileSync(LOGIN, JSON.stringify({ login: USER }));
  process.stdout.write(`Signed in as ${USER}.\n`);
  process.exit(0);
}
if (!process.argv.includes("--stdio")) {
  process.stderr.write("usage: copilot --headless --stdio | copilot login\n");
  process.exit(2);
}

/** Read once at startup, as real Copilot does. FAKE_COPILOT_USER starts signed in, like a `gh` login. */
const signedInAs = existsSync(LOGIN)
  ? (JSON.parse(readFileSync(LOGIN, "utf8")) as { login: string }).login
  : (process.env.FAKE_COPILOT_USER ?? null);

const EFFORTS = ["low", "medium", "high"];
const MODELS = [
  {
    id: "auto",
    name: "Auto",
    capabilities: {},
    billing: { discountPercent: 10 },
  },
  {
    id: "gpt-fake",
    name: "GPT Fake",
    capabilities: { supports: { reasoningEffort: true, toolCalls: true } },
    supportedReasoningEfforts: EFFORTS,
    defaultReasoningEffort: "medium",
    billing: { multiplier: 1 },
    policy: { state: "enabled" },
  },
  {
    id: "claude-fake",
    name: "Claude Fake",
    capabilities: { supports: { toolCalls: true } },
    billing: { multiplier: 0 },
    policy: { state: "enabled" },
  },
  {
    id: "blocked-fake",
    name: "Blocked Fake",
    capabilities: {},
    policy: { state: "disabled" },
  },
];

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
      // Copilot stops after a terminal tool, so this never reaches the chat.
      reply: () => "Tea, probably.",
    };
  }
  if (text.includes("spend my requests")) {
    return {
      reply: () => "",
      error: {
        errorType: "quota",
        statusCode: 402,
        message: "You have no premium requests remaining.",
      },
    };
  }
  if (text.includes("take your time")) {
    return {
      reply: () => "Thinking about it slowly, ".repeat(200),
      delayMs: 50,
    };
  }
  return { reply: () => "Got it." };
}

// JSON-RPC over stdio with Content-Length headers (vscode-jsonrpc's framing).
function send(message: object) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
  );
}

/** A turn in progress; Stop marks it aborted. */
type Run = { aborted: boolean };
type Session = {
  id: string;
  tools: { name: string; isTerminal?: boolean }[];
  run: Run | null;
  /** The prompt so far, as Copilot would send it: system message, tools, then every turn's input and output. */
  prompt: string[];
};
const sessions = new Map<string, Session>();
/** Tool calls waiting on the app, by request id. */
const pendingTools = new Map<string, (result: unknown) => void>();

let lastEventId: string | null = null;
function emit(sessionId: string, type: string, data: Params) {
  const id = randomUUID();
  send({
    method: "session.event",
    params: {
      sessionId,
      event: {
        type,
        data,
        id,
        timestamp: new Date().toISOString(),
        parentId: lastEventId,
      },
    },
  });
  lastEventId = id;
}

/** The text a tool result gives the model, and whether it succeeded. */
function outputOf(result: unknown): { text: string; ok: boolean } {
  if (typeof result === "string") {
    return { text: result, ok: true };
  }
  const object = (result ?? {}) as {
    textResultForLlm?: string;
    resultType?: string;
  };
  return {
    text: object.textResultForLlm ?? "",
    ok: object.resultType !== "failure",
  };
}

/** Streams words of a message, unless the turn is stopped. Returns false when it was. */
async function stream(
  session: Session,
  run: Run,
  type: "assistant.message_delta" | "assistant.reasoning_delta",
  idKey: "messageId" | "reasoningId",
  id: string,
  text: string,
  delayMs: number
) {
  for (const word of text.split(AFTER_SPACE)) {
    if (run.aborted) {
      return false;
    }
    emit(session.id, type, { [idKey]: id, deltaContent: word });
    // biome-ignore lint/performance/noAwaitInLoops: streams words in order.
    await sleep(delayMs);
  }
  return !run.aborted;
}

async function runTurn(session: Session, prompt: string) {
  const run: Run = { aborted: false };
  session.run = run;
  session.prompt.push(`user: ${prompt}`);
  appendFileSync(
    MODEL_LOG,
    `${JSON.stringify({ sessionId: session.id, prompt: session.prompt.join("\n\n") })}\n`
  );
  const plan = script(latestOf(prompt));
  const delayMs = plan.delayMs ?? DELTA_MS;
  const finish = () => {
    if (session.run === run) {
      session.run = null;
    }
    emit(session.id, "session.idle", run.aborted ? { aborted: true } : {});
  };
  emit(session.id, "assistant.turn_start", { turnId: "0" });
  if (plan.error) {
    emit(session.id, "session.error", plan.error);
    finish();
    return;
  }
  if (plan.thoughts) {
    const reasoningId = randomUUID();
    const content = plan.thoughts.join("\n\n");
    if (
      !(await stream(
        session,
        run,
        "assistant.reasoning_delta",
        "reasoningId",
        reasoningId,
        content,
        delayMs
      ))
    ) {
      finish();
      return;
    }
    emit(session.id, "assistant.reasoning", { reasoningId, content });
  }
  let output = "";
  if (plan.tool) {
    const toolCallId = `call_${randomUUID()}`;
    emit(session.id, "assistant.message", {
      messageId: randomUUID(),
      content: "",
      toolRequests: [{ toolCallId, ...plan.tool, type: "function" }],
    });
    const offered = session.tools.find((tool) => tool.name === plan.tool?.name);
    if (offered) {
      const requestId = randomUUID();
      const answered = new Promise<unknown>((resolve) =>
        pendingTools.set(requestId, resolve)
      );
      emit(session.id, "external_tool.requested", {
        requestId,
        sessionId: session.id,
        toolCallId,
        toolName: plan.tool.name,
        arguments: plan.tool.arguments,
        hasHandler: true,
      });
      const result = outputOf(await answered);
      emit(session.id, "external_tool.completed", { requestId });
      emit(session.id, "tool.execution_complete", {
        toolCallId,
        success: result.ok,
        result: { content: result.text },
      });
      output = result.text;
      session.prompt.push(
        `call: ${plan.tool.name} ${JSON.stringify(plan.tool.arguments)}`,
        `result: ${output}`
      );
      // A successful terminal tool ends the turn without another model call.
      if (offered.isTerminal && result.ok) {
        emit(session.id, "assistant.turn_end", { turnId: "0" });
        finish();
        return;
      }
    } else {
      output = `No tool named ${plan.tool.name}.`;
    }
    emit(session.id, "assistant.turn_end", { turnId: "0" });
    emit(session.id, "assistant.turn_start", { turnId: "1" });
  }
  const messageId = randomUUID();
  const reply = plan.reply(output);
  session.prompt.push(`assistant: ${reply}`);
  emit(session.id, "assistant.message_start", { messageId });
  if (
    await stream(
      session,
      run,
      "assistant.message_delta",
      "messageId",
      messageId,
      reply,
      delayMs
    )
  ) {
    emit(session.id, "assistant.message", {
      messageId,
      content: reply,
      toolRequests: [],
    });
  }
  // The call that carried the prompt costs a premium request (its model's multiplier).
  emit(session.id, "assistant.usage", {
    model: "gpt-fake",
    inputTokens: 900,
    outputTokens: 100,
    cost: 1,
    initiator: "user",
  });
  emit(session.id, "assistant.turn_end", { turnId: "1" });
  finish();
}

/**
 * With FAKE_COPILOT_BRAIN, the token burn scenarios' script (e2e/burn/brain.ts)
 * plays the model, tool after tool. Each step is a model call that reads the
 * whole session so far, logged with what it held; only the first, which
 * carries the prompt, costs a premium request.
 */
async function brainTurn(session: Session, prompt: string) {
  // Node runs this file as is, so the import names the .ts file itself.
  const brain = "../burn/brain.ts";
  const { decide, latestOf: newestOf } = (await import(
    brain
  )) as typeof import("../burn/brain");
  const run: Run = { aborted: false };
  session.run = run;
  const start = session.prompt.push(`user: ${prompt}`);
  const latest = newestOf(prompt);
  let lastOutput = "";
  for (let step = 0; !run.aborted; step++) {
    const reply = decide({ latest, step, lastOutput });
    const said = "text" in reply ? reply.text : JSON.stringify(reply.args);
    appendFileSync(
      MODEL_LOG,
      `${JSON.stringify({
        sessionId: session.id,
        prompt: session.prompt.join("\n\n"),
        system: session.prompt[0],
        tools: session.prompt[1],
        history: session.prompt.slice(2, start).join("\n\n"),
        loop: session.prompt.slice(start).join("\n\n"),
        step,
        premium: step === 0 ? 1 : 0,
        output: Math.ceil(Buffer.byteLength(said) / 4),
      })}\n`
    );
    emit(session.id, "assistant.turn_start", { turnId: String(step) });
    emit(session.id, "assistant.usage", {
      model: "gpt-fake",
      inputTokens: Math.ceil(session.prompt.join("\n\n").length / 4),
      outputTokens: Math.ceil(Buffer.byteLength(said) / 4),
      cost: step === 0 ? 1 : 0,
      initiator: step === 0 ? "user" : "agent",
    });
    if ("text" in reply) {
      const messageId = randomUUID();
      session.prompt.push(`assistant: ${reply.text}`);
      emit(session.id, "assistant.message", {
        messageId,
        content: reply.text,
        toolRequests: [],
      });
      emit(session.id, "assistant.turn_end", { turnId: String(step) });
      break;
    }
    const toolCallId = `call_${randomUUID()}`;
    const tool = { name: reply.tool, arguments: reply.args };
    emit(session.id, "assistant.message", {
      messageId: randomUUID(),
      content: "",
      toolRequests: [{ toolCallId, ...tool, type: "function" }],
    });
    const offered = session.tools.find(({ name }) => name === reply.tool);
    const requestId = randomUUID();
    const answered = new Promise<unknown>((resolve) =>
      pendingTools.set(requestId, resolve)
    );
    emit(session.id, "external_tool.requested", {
      requestId,
      sessionId: session.id,
      toolCallId,
      toolName: tool.name,
      arguments: tool.arguments,
      hasHandler: true,
    });
    // biome-ignore lint/performance/noAwaitInLoops: one tool call at a time, like the model.
    const result = offered ? outputOf(await answered) : { text: "", ok: false };
    emit(session.id, "external_tool.completed", { requestId });
    emit(session.id, "tool.execution_complete", {
      toolCallId,
      success: result.ok,
      result: { content: result.text },
    });
    lastOutput = result.text;
    session.prompt.push(
      `call: ${tool.name} ${JSON.stringify(tool.arguments)}`,
      `result: ${result.text}`
    );
    emit(session.id, "assistant.turn_end", { turnId: String(step) });
    if (offered?.isTerminal && result.ok) {
      break;
    }
  }
  if (session.run === run) {
    session.run = null;
  }
  emit(session.id, "session.idle", run.aborted ? { aborted: true } : {});
}

/** The answer to each method the app calls, or undefined when it's unknown. */
function handle(method: string, params: Params): unknown {
  switch (method) {
    case "connect":
      return {
        ok: true,
        protocolVersion: 4,
        version: "1.0.116-fake",
        taskKinds: ["agent", "shell", "client"],
      };
    case "ping":
      return {
        message: "pong",
        timestamp: Date.now(),
        protocolVersion: 4,
      };
    case "auth.getStatus":
      return signedInAs
        ? {
            isAuthenticated: true,
            authType: "user",
            host: "https://github.com",
            login: signedInAs,
            statusMessage: signedInAs,
          }
        : { isAuthenticated: false, statusMessage: "Not signed in" };
    case "models.list":
      return {
        models: MODELS,
        auto: { defaultTier: "balance", tiers: [], providerId: "copilot" },
      };
    case "session.create": {
      const id = String(params.sessionId ?? randomUUID());
      const tools = (
        params.tools as { definitions?: Session["tools"] } | undefined
      )?.definitions;
      const system = (params.systemMessage as { content?: string } | undefined)
        ?.content;
      sessions.set(id, {
        id,
        tools: tools ?? [],
        run: null,
        prompt: [system ?? "", JSON.stringify(tools ?? [])],
      });
      return {
        sessionId: id,
        startTime: new Date().toISOString(),
        isRemote: false,
        mode: "interactive",
        capabilities: {
          ui: {
            elicitation: false,
            mcpApps: false,
            canvases: false,
            autoModeRecovery: false,
          },
          extensions: false,
        },
        modelState: {},
      };
    }
    case "session.options.update":
      return { success: true, pluginHookCount: 0 };
    case "session.send": {
      const session = sessions.get(String(params.sessionId));
      if (session) {
        // The reply streams after the send is answered, as with real Copilot.
        const play = process.env.FAKE_COPILOT_BRAIN ? brainTurn : runTurn;
        setTimeout(() => void play(session, String(params.prompt)), 5);
      }
      return { messageId: randomUUID() };
    }
    case "session.tools.handlePendingToolCall":
      pendingTools.get(String(params.requestId))?.(params.result ?? "");
      pendingTools.delete(String(params.requestId));
      return { success: true };
    case "session.abort": {
      const run = sessions.get(String(params.sessionId))?.run;
      if (run) {
        run.aborted = true;
      }
      return { success: true };
    }
    case "session.detach":
    case "session.delete":
      sessions.delete(String(params.sessionId));
      return { success: true };
    case "runtime.shutdown":
      setTimeout(() => process.exit(0), 10);
      return null;
    default:
      return undefined;
  }
}

function receive(message: Incoming) {
  const { id, method, params = {} } = message;
  if (!method) {
    return;
  }
  appendFileSync(LOG, `${JSON.stringify({ method, params })}\n`);
  const result = handle(method, params);
  if (id === undefined) {
    return;
  }
  send(
    result === undefined
      ? { id, error: { code: -32_601, message: `${method} isn't faked.` } }
      : { id, result }
  );
}

let buffer = Buffer.alloc(0);
const HEADER_END = "\r\n\r\n";
const CONTENT_LENGTH = /Content-Length: (?<length>\d+)/iu;
process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  // Each message is a header, a blank line and a body; one may arrive in pieces.
  for (
    let end = buffer.indexOf(HEADER_END);
    end >= 0;
    end = buffer.indexOf(HEADER_END)
  ) {
    const length = Number(
      CONTENT_LENGTH.exec(buffer.subarray(0, end).toString())?.groups?.length
    );
    const start = end + HEADER_END.length;
    if (buffer.length < start + length) {
      return;
    }
    const body = buffer.subarray(start, start + length).toString();
    buffer = buffer.subarray(start + length);
    receive(JSON.parse(body) as Incoming);
  }
});
process.stdin.on("end", () => process.exit(0));
