import type { ModelMessage, ToolSet } from "ai";
import { asSchema } from "ai";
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

const textOf = (message: ModelMessage) =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
        .join("\n");

/**
 * Renders a conversation as one prompt, for engines that take a single message
 * per turn. The history is already a transcript (see history.ts), so this only
 * marks which lines the bot wrote.
 */
export function transcript(messages: ModelMessage[]): string {
  const earlier = messages.slice(0, -1);
  const latest = messages.at(-1);
  const latestText = latest ? textOf(latest) : "(It's your turn.)";
  if (earlier.length === 0) {
    return latestText;
  }
  const lines = earlier.map(
    (message) =>
      `${message.role === "assistant" ? "You" : "Them"}: ${textOf(message)}`
  );
  return `The conversation so far, oldest first. Lines marked "You" are what you said.\n\n${lines.join("\n\n")}\n\nLatest:\n${latestText}`;
}
