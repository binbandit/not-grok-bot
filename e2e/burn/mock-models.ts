import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { BrainInput, BrainReply } from "./brain";
import { decide, latestOf } from "./brain";
import type { AnthropicBlock, Ledger, PartKind } from "./ledger";
import { tokensOf } from "./ledger";

// One local server that speaks the three model APIs the engines use, each
// answered by the same script (brain.ts) and counted in the ledger:
// - Chat Completions, for the AI gateway engine (the AI SDK)
// - Anthropic Messages, for the real `claude` CLI (Claude Code)
// - the Responses API, for the real `codex app-server`
// It also serves a tiny shop for the browsing scenario. With `upstream`, the
// Messages API is passed through to a real Anthropic endpoint instead, and
// the real usage is counted.

type Json = Record<string, unknown>;
/** A stretch of an OpenAI-style prompt and who put it there. */
type Piece = { part: PartKind; text: string };
type Upstream = { baseUrl: string; token: string };

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const json = (value: unknown) => JSON.stringify(value);

/** The text of a content value: a string, or blocks/items with `text`. */
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : list(content)
        .map((part) =>
          isRecord(part) ? text(part.text) || textOf(part.content) : ""
        )
        .join("\n\n");

const BOT_NAME = /You are (?<name>[^,\n]+), an AI teammate/u;
/** Which bot a call is from, by its system prompt. */
export const botOf = (system: string) =>
  BOT_NAME.exec(system)?.groups?.name ?? "";

const outputTokens = (reply: BrainReply) =>
  tokensOf(
    Buffer.byteLength("text" in reply ? reply.text : json(reply.args)) +
      ("tool" in reply ? reply.tool.length : 0)
  );

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return { raw, body: raw ? (JSON.parse(raw) as Json) : {} };
  } catch {
    return { raw, body: {} };
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(json(body));
}

function sse(response: ServerResponse, events: Json[], named = true) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) {
    response.write(
      named
        ? `event: ${text(event.type)}\ndata: ${json(event)}\n\n`
        : `data: ${json(event)}\n\n`
    );
  }
  response.end(named ? "" : "data: [DONE]\n\n");
}

// --- Chat Completions (the gateway) ---------------------------------------

function chatCompletions(ledger: Ledger, body: Json, response: ServerResponse) {
  const messages = list(body.messages).filter(isRecord);
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  const after = messages.slice(lastUser + 1);
  const input: BrainInput = {
    latest: textOf(messages[lastUser]?.content),
    step: after.filter((message) => message.role === "assistant").length,
    lastOutput: textOf(after.findLast((m) => m.role === "tool")?.content),
  };
  const reply = decide(input);
  const model = text(body.model);
  if (body.stream !== true) {
    sendJson(response, 200, {
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "text" in reply ? reply.text : "",
          },
          finish_reason: "stop",
        },
      ],
    });
    return;
  }
  const tools = list(body.tools);
  ledger.prefixed(
    {
      bot: botOf(textOf(messages.find((m) => m.role === "system")?.content)),
      model,
      kind: after.length > 0 ? "step" : "turn",
      output: outputTokens(reply),
      params: {
        maxTokens: typeof body.max_tokens === "number" ? body.max_tokens : null,
        effort: text(body.reasoning_effort) || null,
      },
    },
    [
      { part: "app-tools", text: tools.length > 0 ? json(tools) : "" },
      ...messages.map(
        (message, i): Piece => ({
          part:
            message.role === "system"
              ? "app-system"
              : i > lastUser
                ? "loop"
                : "app-transcript",
          text: json(message),
        })
      ),
    ],
    ""
  );
  const chunk = (delta: Json, finish: string | null = null) => ({
    id: "burn",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  sse(
    response,
    "text" in reply
      ? [chunk({ role: "assistant", content: reply.text }), chunk({}, "stop")]
      : [
          chunk({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `call_${Math.random().toString(36).slice(2)}`,
                type: "function",
                function: { name: reply.tool, arguments: json(reply.args) },
              },
            ],
          }),
          chunk({}, "tool_calls"),
        ],
    false
  );
}

// --- Anthropic Messages (Claude Code) --------------------------------------

const CLI_SYSTEM = /^(?:x-anthropic-billing-header|You are a Claude agent)/u;
const BOT_TOOL_PREFIX = "mcp__ngb__";
const MAX_CACHE_MARKS = 4;

/** A Messages request as ordered blocks, each with who put it there and whether it's marked for the cache. */
function anthropicBlocks(body: Json): AnthropicBlock[] {
  const blocks: AnthropicBlock[] = [];
  const add = (kind: PartKind, value: unknown) => {
    const serialized = json(value);
    // A mark says where to cache, it isn't part of what's cached.
    const { cache_control: mark, ...rest } = isRecord(value) ? value : {};
    blocks.push({
      part: { kind, bytes: Buffer.byteLength(serialized) },
      marked: isRecord(mark),
      key: isRecord(value) ? json(rest) : serialized,
    });
  };
  for (const tool of list(body.tools).filter(isRecord)) {
    add(
      text(tool.name).startsWith(BOT_TOOL_PREFIX) ? "app-tools" : "cli-tools",
      tool
    );
  }
  for (const block of list(body.system).filter(isRecord)) {
    add(CLI_SYSTEM.test(text(block.text)) ? "cli-system" : "app-system", block);
  }
  const messages = list(body.messages).filter(isRecord);
  const transcript = transcriptIndex(messages);
  for (const [i, message] of messages.entries()) {
    const content =
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : list(message.content);
    for (const block of content) {
      const value = isRecord(block) ? block : {};
      const blockText = text(value.text);
      if (
        message.role === "system" ||
        blockText.startsWith("<system-reminder>")
      ) {
        add("cli-context", value);
      } else if (i > transcript || value.type !== "text") {
        add("loop", value);
      } else {
        add("app-transcript", value);
      }
    }
  }
  return blocks;
}

/** A Messages call opens a turn when nothing the model did follows the chat yet. */
function anthropicKind(body: Json): "turn" | "step" | "helper" {
  if (isHelper(body)) {
    return "helper";
  }
  const messages = list(body.messages).filter(isRecord);
  return messages
    .slice(transcriptIndex(messages) + 1)
    .some((message) => message.role === "assistant")
    ? "step"
    : "turn";
}

const systemTextOf = (body: Json) =>
  typeof body.system === "string" ? body.system : textOf(body.system);

/** The user message that carries the chat (the last one that isn't tool results). */
function transcriptIndex(messages: Json[]) {
  return messages.findLastIndex(
    (message) =>
      message.role === "user" &&
      !list(message.content).some(
        (block) => isRecord(block) && block.type === "tool_result"
      )
  );
}

function anthropicInput(body: Json): BrainInput {
  const messages = list(body.messages).filter(isRecord);
  const at = transcriptIndex(messages);
  const after = messages.slice(at + 1);
  const results = after.flatMap((message) =>
    list(message.content).filter(
      (block) => isRecord(block) && block.type === "tool_result"
    )
  );
  return {
    latest: latestOf(
      list(messages[at]?.content)
        .map((block) =>
          isRecord(block) && !text(block.text).startsWith("<system-reminder>")
            ? text(block.text)
            : ""
        )
        .filter(Boolean)
        .join("\n\n")
    ),
    step: after.filter((message) => message.role === "assistant").length,
    lastOutput: results.length > 0 ? textOf(results.at(-1)) : "",
  };
}

const isHelper = (body: Json) =>
  list(body.tools).length === 0 &&
  (isRecord(body.output_config) && isRecord(body.output_config.format)
    ? true
    : list(body.system).some((block) =>
        text(isRecord(block) ? block.text : "").includes(
          "naming a coding session"
        )
      ));

function anthropicParams(body: Json) {
  const thinking = isRecord(body.thinking) ? body.thinking : {};
  const config = isRecord(body.output_config) ? body.output_config : {};
  return {
    maxTokens: typeof body.max_tokens === "number" ? body.max_tokens : null,
    thinking:
      [text(thinking.type), thinking.budget_tokens].filter(Boolean).join(" ") ||
      null,
    effort: text(config.effort) || null,
  };
}

function anthropicMessages(
  ledger: Ledger,
  body: Json,
  response: ServerResponse
) {
  const model = text(body.model);
  const helper = isHelper(body);
  const input = anthropicInput(body);
  const reply: BrainReply = helper
    ? { text: '{"title":"Bot turn"}' }
    : decide(input);
  // A helper call is all the CLI's own, whatever its parts look like.
  const blocks = anthropicBlocks(body).map((one) =>
    helper
      ? {
          ...one,
          part: {
            ...one.part,
            kind: one.part.kind.includes("system")
              ? ("cli-system" as const)
              : ("cli-context" as const),
          },
        }
      : one
  );
  // Like the real API, which turns a request with more marks away.
  const marks = blocks.filter((one) => one.marked).length;
  if (marks > MAX_CACHE_MARKS) {
    sendJson(response, 400, {
      type: "error",
      error: {
        type: "invalid_request_error",
        message: `A maximum of ${MAX_CACHE_MARKS} blocks with cache_control may be provided. Found ${marks}.`,
      },
    });
    return;
  }
  const call = ledger.anthropic(
    {
      bot: botOf(systemTextOf(body)),
      model,
      kind: anthropicKind(body),
      output: outputTokens(reply),
      params: anthropicParams(body),
    },
    blocks
  );
  const usage = {
    input_tokens: call.input - call.cached - call.written,
    cache_read_input_tokens: call.cached,
    cache_creation_input_tokens: call.written,
    output_tokens: 0,
  };
  const message = {
    id: `msg_${Math.random().toString(36).slice(2)}`,
    type: "message",
    role: "assistant",
    model,
    content: [],
    stop_reason: null,
    usage,
  };
  if (body.stream !== true) {
    sendJson(response, 200, {
      ...message,
      content: [{ type: "text", text: "text" in reply ? reply.text : "" }],
      stop_reason: "end_turn",
      usage: { ...usage, output_tokens: call.output },
    });
    return;
  }
  const block =
    "text" in reply
      ? [
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: reply.text || " " },
          },
        ]
      : [
          {
            type: "content_block_start",
            index: 0,
            content_block: {
              type: "tool_use",
              id: `toolu_${Math.random().toString(36).slice(2)}`,
              name: `${BOT_TOOL_PREFIX}${reply.tool}`,
              input: {},
            },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: json(reply.args) },
          },
        ];
  sse(response, [
    { type: "message_start", message },
    ...block,
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: "text" in reply ? "end_turn" : "tool_use",
        stop_sequence: null,
      },
      usage: { output_tokens: call.output },
    },
    { type: "message_stop" },
  ]);
}

/** Passes a Messages request through to the real API and counts what it reports. */
async function anthropicUpstream(
  ledger: Ledger,
  upstream: Upstream,
  request: IncomingMessage,
  raw: string,
  body: Json,
  response: ServerResponse
) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (
      typeof value === "string" &&
      ![
        "host",
        "authorization",
        "x-api-key",
        "content-length",
        "connection",
      ].includes(name)
    ) {
      headers.set(name, value);
    }
  }
  headers.set("authorization", `Bearer ${upstream.token}`);
  const reached = await fetch(`${upstream.baseUrl}${request.url ?? ""}`, {
    method: request.method,
    headers,
    body:
      request.method === "GET" || request.method === "HEAD" ? undefined : raw,
  });
  response.writeHead(reached.status, {
    "content-type": reached.headers.get("content-type") ?? "application/json",
  });
  let seen = "";
  for await (const chunk of reached.body ?? []) {
    seen += Buffer.from(chunk).toString("utf8");
    response.write(chunk);
  }
  response.end();
  if (
    !request.url?.startsWith("/v1/messages") ||
    request.url.includes("count_tokens")
  ) {
    return;
  }
  const usage = realUsage(seen);
  ledger.anthropic(
    {
      bot: botOf(systemTextOf(body)),
      model: text(body.model),
      kind: anthropicKind(body),
      output: usage.output,
      params: anthropicParams(body),
    },
    anthropicBlocks(body),
    usage
  );
}

/** The usage a Messages response reported: message_start's input side, the last delta's output. */
function realUsage(stream: string) {
  const usage = { input: 0, cached: 0, written: 0, output: 0 };
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data: ")) {
      continue;
    }
    let event: Json;
    try {
      event = JSON.parse(line.slice(6)) as Json;
    } catch {
      continue;
    }
    const reported = isRecord(event.usage)
      ? event.usage
      : isRecord(event.message) && isRecord(event.message.usage)
        ? event.message.usage
        : null;
    if (!reported) {
      continue;
    }
    const count = (key: string) =>
      typeof reported[key] === "number" ? reported[key] : null;
    usage.input = count("input_tokens") ?? usage.input;
    usage.cached = count("cache_read_input_tokens") ?? usage.cached;
    usage.written = count("cache_creation_input_tokens") ?? usage.written;
    usage.output = count("output_tokens") ?? usage.output;
  }
  return usage;
}

// --- Responses API (Codex) -------------------------------------------------

/** Codex's own tools, wherever it puts them (top-level, or inside `exec` in code mode). */
const CODEX_TOOLS = new Set([
  "exec",
  "wait",
  "request_user_input",
  "request_user_input_async",
  "send_message_to_user_async",
  "sleep",
  "apply_patch",
  "view_image",
  "update_plan",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
  "clock__curr_time",
  "web_search",
  "shell",
  "exec_command",
  "write_stdin",
]);
const SECTION = /### `(?<name>[^`]+)`/gu;

/** `additional_tools`, cut into Codex's scaffolding and the bot's own tools (their declarations inside `exec`). */
function toolPieces(serialized: string): Piece[] {
  const starts = [...serialized.matchAll(SECTION)];
  if (starts.length === 0) {
    return [{ part: "cli-tools", text: serialized }];
  }
  const pieces: Piece[] = [
    { part: "cli-tools", text: serialized.slice(0, starts[0]?.index ?? 0) },
  ];
  for (const [i, start] of starts.entries()) {
    const from = start.index ?? 0;
    const next = starts[i + 1]?.index ?? serialized.length;
    const namespace = serialized.indexOf("\\n## ", from);
    const end = namespace > from && namespace < next ? namespace : next;
    const name = start.groups?.name ?? "";
    pieces.push({
      part: CODEX_TOOLS.has(name) ? "cli-tools" : "app-tools",
      text: serialized.slice(from, end),
    });
    if (end < next) {
      pieces.push({ part: "cli-tools", text: serialized.slice(end, next) });
    }
  }
  return pieces;
}

const CALLS = new Set(["function_call", "custom_tool_call"]);
const OUTPUTS = new Set(["function_call_output", "custom_tool_call_output"]);

function responsesInput(items: Json[]): { input: BrainInput; at: number } {
  const at = items.findLastIndex(
    (item) =>
      item.role === "user" &&
      !textOf(item.content).startsWith("<environment_context>")
  );
  const after = items.slice(at + 1);
  const output = after.findLast((item) => OUTPUTS.has(text(item.type)));
  return {
    at,
    input: {
      latest: latestOf(textOf(items[at]?.content)),
      step: after.filter((item) => CALLS.has(text(item.type))).length,
      lastOutput: output
        ? typeof output.output === "string"
          ? output.output
          : textOf(output.output)
        : "",
    },
  };
}

/** Which tool form the model gets: its tools inside a JavaScript `exec` (code mode), or as plain functions. */
const codeMode = (body: Json, items: Json[]) =>
  [...list(body.tools), ...items.flatMap((item) => list(item.tools))].some(
    (tool) =>
      isRecord(tool) &&
      (tool.name === "exec" ||
        list(tool.tools).some(
          (inner) => isRecord(inner) && inner.name === "exec"
        ))
  );

function responses(ledger: Ledger, body: Json, response: ServerResponse) {
  const items = list(body.input).filter(isRecord);
  const { input, at } = responsesInput(items);
  const reply = decide(input);
  const model = text(body.model);
  const pieces: Piece[] = [
    { part: "cli-system", text: text(body.instructions) },
    ...list(body.tools)
      .filter(isRecord)
      .map(
        (tool): Piece => ({
          part: CODEX_TOOLS.has(text(tool.name)) ? "cli-tools" : "app-tools",
          text: json(tool),
        })
      ),
  ];
  for (const [i, item] of items.entries()) {
    const serialized = json(item);
    const itemText = textOf(item.content);
    if (item.type === "additional_tools") {
      pieces.push(...toolPieces(serialized));
    } else if (item.role === "developer") {
      pieces.push({
        part: itemText.startsWith("<") ? "cli-context" : "app-system",
        text: serialized,
      });
    } else if (
      itemText.startsWith("<environment_context>") ||
      item.type === "configuration_update"
    ) {
      pieces.push({ part: "cli-context", text: serialized });
    } else {
      pieces.push({
        part: i > at ? "loop" : "app-transcript",
        text: serialized,
      });
    }
  }
  const reasoning = isRecord(body.reasoning) ? body.reasoning : {};
  const call = ledger.prefixed(
    {
      bot: botOf(
        items
          .filter((one) => one.role === "developer")
          .map((one) => textOf(one.content))
          .join("\n")
      ),
      model,
      kind: at === items.length - 1 ? "turn" : "step",
      output: outputTokens(reply),
      params: {
        effort: text(reasoning.effort) || null,
        summary: text(reasoning.summary) || null,
        maxTokens:
          typeof body.max_output_tokens === "number"
            ? body.max_output_tokens
            : null,
        verbosity: isRecord(body.text)
          ? text(body.text.verbosity) || null
          : null,
      },
    },
    pieces,
    text(body.prompt_cache_key)
  );
  const id = `resp_${Math.random().toString(36).slice(2)}`;
  const usage = {
    input_tokens: call.input,
    input_tokens_details: { cached_tokens: call.cached },
    output_tokens: call.output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: call.input + call.output,
  };
  let item: Json;
  if ("text" in reply) {
    item = {
      type: "message",
      role: "assistant",
      id: `msg_${id}`,
      content: [{ type: "output_text", text: reply.text }],
    };
  } else if (codeMode(body, items)) {
    item = {
      type: "custom_tool_call",
      id: `ctc_${id}`,
      call_id: `call_${id}`,
      name: "exec",
      input: `const result = await tools.${reply.tool}(${json(reply.args)});\ntext(result);`,
    };
  } else {
    item = {
      type: "function_call",
      id: `fc_${id}`,
      call_id: `call_${id}`,
      name: reply.tool,
      arguments: json(reply.args),
    };
  }
  sse(response, [
    { type: "response.created", response: { id } },
    ...("text" in reply
      ? [
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { ...item, content: [] },
          },
          {
            type: "response.output_text.delta",
            delta: reply.text,
            item_id: item.id,
            output_index: 0,
            content_index: 0,
          },
        ]
      : []),
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id, usage } },
  ]);
}

// --- The shop the browsing scenario reads ----------------------------------

const SHOP = `<!doctype html><title>Kettle shop</title><h1>Kettles</h1><p>Our steel kettle boils a litre in three minutes.</p><a href="/shop/kettle">Details</a><a href="/shop/cart">Cart</a>`;
const KETTLE =
  "<!doctype html><title>Steel kettle</title><h1>Steel kettle</h1><p>Price: $39. Ships tomorrow.</p><button>Add to cart</button>";

export type BurnMock = Awaited<ReturnType<typeof startBurnMock>>;

/** Starts the server; `upstream` passes Claude Code's calls through to a real endpoint. */
export async function startBurnMock(ledger: Ledger, upstream?: Upstream) {
  const server = createServer(async (request, response) => {
    const url = request.url ?? "";
    if (url.startsWith("/shop")) {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(url.startsWith("/shop/kettle") ? KETTLE : SHOP);
      return;
    }
    const { raw, body } = await readBody(request);
    if (process.env.BURN_DEBUG) {
      process.stderr.write(`[burn] ${request.method} ${url} ${raw.length}B\n`);
    }
    // Claude Code's calls (it names the API version), not the gateway's.
    if (upstream && request.headers["anthropic-version"]) {
      await anthropicUpstream(ledger, upstream, request, raw, body, response);
      return;
    }
    if (url.endsWith("/models")) {
      sendJson(response, 200, {
        data: [{ id: "mock-model" }, { id: "mock-light" }],
      });
    } else if (url.startsWith("/v1/chat/completions")) {
      chatCompletions(ledger, body, response);
    } else if (url.startsWith("/v1/messages/count_tokens")) {
      sendJson(response, 200, { input_tokens: tokensOf(raw.length) });
    } else if (url.startsWith("/v1/messages")) {
      anthropicMessages(ledger, body, response);
    } else if (url.startsWith("/v1/responses")) {
      responses(ledger, body, response);
    } else {
      sendJson(response, 200, {});
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    /** For the gateway's settings (Chat Completions). */
    gatewayUrl: `${origin}/v1`,
    shopUrl: `${origin}/shop`,
    /** Whether Claude Code's calls reach a real model, which doesn't follow the script. */
    realClaude: upstream !== undefined,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
