import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

// A stand-in for the `claude` CLI, so the e2e tests can drive the Claude engine
// without a real plan. It speaks just enough of the Agent SDK's stream-json
// protocol (the initialize handshake, a streamed reply, a plan limit) and the
// `auth` commands. State lives in $FAKE_CLAUDE_DIR: `signed-in` marks the
// login, `expired` makes turns fail on it (while `auth status` still says
// signed in, as Claude Code does), and a key in its environment counts as
// signed in too. `calls.jsonl` gets each run's arguments, the names of the
// environment variables it was started with and the base URL among them,
// `initialize.jsonl` each session's initialize request (the system prompt is
// in it), and `prompts.jsonl` each user message as the Agent SDK sent it.

const dir = process.env.FAKE_CLAUDE_DIR ?? "";
const signedIn = join(dir, "signed-in");
const expired = join(dir, "expired");
const args = process.argv.slice(2);
appendFileSync(
  join(dir, "calls.jsonl"),
  `${JSON.stringify({ args, env: Object.keys(process.env), baseUrl: process.env.ANTHROPIC_BASE_URL })}\n`
);

/** Splits text into words that keep their trailing space, to stream them like tokens. */
const AFTER_SPACE = /(?<= )/u;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODELS = [
  {
    value: "default",
    displayName: "Default (recommended)",
    description: "Use the default model",
    supportsEffort: true,
    supportedEffortLevels: EFFORTS,
  },
  {
    value: "sonnet",
    displayName: "Sonnet",
    description: "Best for everyday tasks",
    supportsEffort: true,
    supportedEffortLevels: EFFORTS,
  },
  {
    value: "opus",
    displayName: "Opus",
    description: "Most capable for complex work",
    supportsEffort: true,
    supportedEffortLevels: EFFORTS,
  },
  {
    value: "haiku",
    displayName: "Haiku",
    description: "Fastest for quick answers",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high"],
  },
  {
    value: "claude-3-5-haiku-20241022",
    displayName: "Claude 3.5 Haiku",
    description: "An older model without effort levels",
  },
];

const send = (message: object) =>
  process.stdout.write(`${JSON.stringify(message)}\n`);

type Incoming = {
  type: string;
  request_id?: string;
  request?: { subtype: string; skills?: string[] };
  message?: { content: string | { type: string; text?: string }[] };
};

/** A turn's newest lines: the blocks after the bot's own last one ("You: …"), as the app sends the whole chat. */
const textOf = (message: Incoming) => {
  const content = message.message?.content ?? "";
  if (typeof content === "string") {
    return content;
  }
  const blocks = content.map((part) => part.text ?? "");
  const mine = blocks.findLastIndex((block) => block.startsWith("You: "));
  return blocks.slice(mine + 1).join("\n\n");
};

const base = {
  session_id: "fake",
  uuid: "00000000-0000-4000-8000-000000000000",
};

function result(text: string, isError: boolean) {
  send({
    ...base,
    type: "result",
    subtype: "success",
    is_error: isError,
    result: text,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    stop_reason: isError ? "stop_sequence" : "end_turn",
    total_cost_usd: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    modelUsage: {},
    permission_denials: [],
  });
}

/** Thinking text only comes through when the run asks for it summed up; otherwise it's left out. */
const sharesThinking = args.includes("--thinking-display=summarized");

/** Streams a reply the way Claude Code does with partial messages on, thinking first. */
function reply(text: string, thinking: string) {
  const event = (body: object) =>
    send({
      ...base,
      type: "stream_event",
      event: body,
      parent_tool_use_id: null,
    });
  event({
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "", signature: "" },
  });
  for (const word of sharesThinking ? thinking.split(AFTER_SPACE) : []) {
    event({
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: word, estimated_tokens: null },
    });
  }
  event({
    type: "content_block_delta",
    index: 0,
    delta: { type: "signature_delta", signature: "fake" },
  });
  event({ type: "content_block_stop", index: 0 });
  event({
    type: "content_block_start",
    index: 1,
    content_block: { type: "text", text: "" },
  });
  for (const word of text.split(AFTER_SPACE)) {
    event({
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: word },
    });
  }
  event({ type: "content_block_stop", index: 1 });
  result(text, false);
}

/** The API turning the login away: an error message, then the failed result. */
function loginRefused() {
  const text =
    "Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again.";
  send({
    ...base,
    type: "assistant",
    error: "authentication_failed",
    parent_tool_use_id: null,
    message: {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model: "<synthetic>",
      content: [{ type: "text", text }],
      stop_reason: "stop_sequence",
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });
  result(text, true);
}

/** A used-up session limit: the rate limit news, the API error, then the failed result. */
function planLimit() {
  // Two hours from now, on the minute, so the reset reads like a clock time.
  const resetsAt = Math.floor(Date.now() / 60_000 + 120) * 60;
  send({
    ...base,
    type: "rate_limit_event",
    rate_limit_info: {
      status: "rejected",
      rateLimitType: "five_hour",
      resetsAt,
      overageStatus: "rejected",
      overageDisabledReason: "org_level_disabled",
      isUsingOverage: false,
    },
  });
  const text = "You've hit your session limit · resets 4:30pm (UTC)";
  send({
    ...base,
    type: "assistant",
    error: "rate_limit",
    parent_tool_use_id: null,
    message: {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model: "<synthetic>",
      content: [{ type: "text", text }],
      stop_reason: "stop_sequence",
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });
  result(text, true);
}

/**
 * With FAKE_CLAUDE_BRAIN, the token burn scenarios' script (e2e/burn/brain.ts)
 * says what to reply. The real CLI runs the bot's tools; this fake can't, so
 * it only ever answers in words.
 */
async function brainReply(latest: string) {
  // Node runs this file as is, so the import names the .ts file itself.
  const brain = "../burn/brain.ts";
  const { decide } = (await import(brain)) as typeof import("../burn/brain");
  const said = decide({ latest, step: 0, lastOutput: "" });
  reply("text" in said ? said.text : "Got it.", "");
}

function answer(message: Incoming) {
  if (message.type === "control_request" && message.request_id) {
    const initialize = message.request?.subtype === "initialize";
    if (initialize) {
      appendFileSync(
        join(dir, "initialize.jsonl"),
        `${JSON.stringify(message.request)}\n`
      );
    }
    send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: initialize
          ? {
              commands: [],
              agents: [],
              output_style: "default",
              available_output_styles: ["default"],
              models: MODELS,
              account: { tokenSource: "claude.ai", apiProvider: "firstParty" },
              mcp_servers_applied: true,
              claude_code_version: "2.1.332",
            }
          : {},
      },
    });
  } else if (message.type === "user") {
    appendFileSync(join(dir, "prompts.jsonl"), `${JSON.stringify(message)}\n`);
    if (existsSync(expired)) {
      loginRefused();
    } else if (textOf(message).toLowerCase().includes("use up my plan")) {
      planLimit();
    } else if (process.env.FAKE_CLAUDE_BRAIN) {
      void brainReply(textOf(message));
    } else {
      reply(
        "Hello from Claude.",
        "**Greeting back**\n\nThey said hello, so a short hello fits."
      );
    }
  }
}

/** What `auth status` says of a key in the environment: signed in, with no account to name. */
const keyed = process.env.ANTHROPIC_AUTH_TOKEN
  ? { loggedIn: true, authMethod: "oauth_token", apiProvider: "firstParty" }
  : null;

if (args[0] === "auth" && args[1] === "status" && keyed) {
  process.stdout.write(JSON.stringify(keyed));
} else if (args[0] === "auth" && args[1] === "status") {
  const loggedIn = existsSync(signedIn);
  process.stdout.write(
    JSON.stringify(
      loggedIn
        ? { loggedIn, authMethod: "claude.ai", email: "sam@example.com" }
        : { loggedIn }
    )
  );
  process.exitCode = loggedIn ? 0 : 1;
} else if (args[0] === "auth" && args[1] === "login") {
  writeFileSync(signedIn, "");
  rmSync(expired, { force: true });
  process.stdout.write("Login successful.\n");
} else {
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim()) {
      answer(JSON.parse(line) as Incoming);
    }
  });
}
