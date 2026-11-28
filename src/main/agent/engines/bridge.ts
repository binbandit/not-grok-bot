import type { ToolSet } from "ai";
import { asSchema } from "ai";
import type { HistoryLine } from "@/agent/history";
import { OLDER_LINE } from "@/agent/threads";
import { describeError } from "@/errors";

// The Claude and Codex engines run their own agent loop, so they call a bot's
// tools themselves. These helpers hand them the same tools the gateway gets
// (same approvals, same workspace limits) and render results as text and images.

type BotTool = ToolSet[string];

export type ToolPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; base64: string };

export type ToolOutcome = { parts: ToolPart[]; isError: boolean };

/** What a tool says it does (AI SDK tools may compute it). */
export const descriptionOf = (tool: BotTool, fallback: string) =>
  (typeof tool.description === "function"
    ? tool.description({ context: undefined })
    : tool.description) || fallback;

/** A tool's input as JSON Schema, the form both CLIs take. */
export async function inputJsonSchema(tool: BotTool) {
  return await asSchema(tool.inputSchema).jsonSchema;
}

const failed = (text: string): ToolOutcome => ({
  parts: [{ type: "text", text }],
  isError: true,
});

/** Runs one of a bot's tools for an engine and renders what it returns. */
export async function runTool(
  tool: BotTool,
  input: unknown,
  toolCallId: string,
  signal: AbortSignal
): Promise<ToolOutcome> {
  if (!tool.execute) {
    return failed("This tool can't be run here.");
  }
  // An engine can still call a tool as Stop lands; nothing starts after it.
  if (signal.aborted) {
    return failed("The turn was stopped, so this didn't run.");
  }
  const schema = asSchema(tool.inputSchema);
  const parsed = schema.validate
    ? await schema.validate(input)
    : ({ success: true, value: input } as const);
  if (!parsed.success) {
    return failed(
      `The input didn't match the tool's schema: ${parsed.error.message}`
    );
  }
  try {
    let output = await tool.execute(parsed.value, {
      toolCallId,
      messages: [],
      abortSignal: signal,
      context: undefined,
    });
    // A streaming tool's last value is its result.
    if (isAsyncIterable(output)) {
      for await (const value of output) {
        output = value;
      }
    }
    return render(
      tool.toModelOutput
        ? await tool.toModelOutput({ toolCallId, input: parsed.value, output })
        : output
    );
  } catch (error) {
    return failed(describeError(error));
  }
}

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && Symbol.asyncIterator in value;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const json = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value);

/** Renders a tool's output (or its `toModelOutput`) as text and images. */
function render(output: unknown): ToolOutcome {
  if (!(isRecord(output) && typeof output.type === "string")) {
    return {
      parts: [{ type: "text", text: json(output ?? "") }],
      isError: false,
    };
  }
  switch (output.type) {
    case "text":
      return {
        parts: [{ type: "text", text: json(output.value) }],
        isError: false,
      };
    case "json":
      return {
        parts: [{ type: "text", text: json(output.value) }],
        isError: false,
      };
    case "error-text":
    case "error-json":
      return failed(json(output.value));
    case "execution-denied":
      return failed(
        typeof output.reason === "string" ? output.reason : "Not allowed."
      );
    case "content":
      return {
        parts: (Array.isArray(output.value) ? output.value : []).map(
          contentPart
        ),
        isError: false,
      };
    default:
      return { parts: [{ type: "text", text: json(output) }], isError: false };
  }
}

function contentPart(part: unknown): ToolPart {
  if (!isRecord(part)) {
    return { type: "text", text: json(part) };
  }
  if (part.type === "text" && typeof part.text === "string") {
    return { type: "text", text: part.text };
  }
  const mediaType = typeof part.mediaType === "string" ? part.mediaType : "";
  const base64 = base64Of(part);
  return mediaType.startsWith("image/") && base64
    ? { type: "image", mediaType, base64 }
    : { type: "text", text: `[${mediaType || "file"} omitted]` };
}

/** The base64 bytes of a file part: `{ type: "file", data: { type: "data", data } }` or `{ type: "file-data", data }`. */
function base64Of(part: Record<string, unknown>): string | null {
  const data =
    part.type === "file-data"
      ? part.data
      : isRecord(part.data) && part.data.type === "data"
        ? part.data.data
        : null;
  if (typeof data === "string") {
    return data;
  }
  return data instanceof Uint8Array
    ? Buffer.from(data).toString("base64")
    : null;
}

/** Added to a bot's instructions by engines that take the chat as text, so it knows how to read it. */
export const TRANSCRIPT_RULES =
  'The chat reaches you as lines, oldest first. Lines marked "You:" are what you said or did, lines marked "Them:" are everyone else\'s, and notes in brackets come from the app. Answer what\'s new since your last lines, and the note at the end.';

const fromApp = (line: HistoryLine) =>
  line.id === OLDER_LINE.id || line.id.startsWith("note:");

/** A line as the transcript shows it: the app's own notes as they are, everyone else's marked by who said them. */
const lineText = (line: HistoryLine) =>
  fromApp(line)
    ? line.text
    : `${line.role === "assistant" ? "You" : "Them"}: ${line.text}`;

/**
 * The chat as text, for engines that take a message per turn: every line,
 * then the turn's note. Lines only ever add on at the end, so each turn's text
 * starts with the last one's.
 */
export const transcript = (lines: readonly HistoryLine[], note: string) =>
  [...lines.map(lineText), note].join("\n\n");

/**
 * The same as one text block per line, for Claude Code, which marks the
 * last block of a prompt for its cache. The next turn's prompt starts with
 * the same blocks, so it reads them back from the cache.
 */
export const transcriptBlocks = (lines: readonly HistoryLine[], note: string) =>
  [...lines.map(lineText), note].map((text) => ({
    type: "text" as const,
    text,
  }));

/**
 * The blocks with a cache mark on the last one, for Claude Code. It marks its
 * own blocks too, but on its newest models its last mark is on an environment
 * block it puts after the chat, a prefix the next turn's longer chat never
 * repeats. This mark ends where the next turn carries on, so that turn reads
 * the whole chat back from the cache. (Its 2 system marks, this one and its
 * last make the API's limit of 4.)
 */
export function cacheMarked(blocks: ReturnType<typeof transcriptBlocks>) {
  const last = blocks.at(-1);
  return last
    ? [
        ...blocks.slice(0, -1),
        { ...last, cache_control: { type: "ephemeral" as const } },
      ]
    : blocks;
}

/** A kept thread this small always carries on. */
const RESUME_FLOOR_TOKENS = 20_000;
/** Roughly how many characters a token is, to size a prompt without a tokenizer. */
const CHARS_PER_TOKEN = 4;

/**
 * Whether an engine's kept thread should start over: besides the chat, it
 * holds every earlier turn's tool calls and results, which the transcript
 * leaves out. Once a model call there reads `inputTokens`, more than three
 * times what starting over would send (`freshChars` of instructions, tools
 * and transcript), the cache it reads from costs more than it saves.
 */
export const outgrown = (inputTokens: number, freshChars: number) =>
  inputTokens >
  Math.max(RESUME_FLOOR_TOKENS, (3 * freshChars) / CHARS_PER_TOKEN);
