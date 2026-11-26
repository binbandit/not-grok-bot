import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  createSdkMcpServer,
  query,
  tool as sdkTool,
} from "@anthropic-ai/claude-agent-sdk";
import type { ToolSet } from "ai";
import { z } from "zod";
import type { ToolPart } from "@/agent/engines/bridge";
import {
  descriptionOf,
  inputJsonSchema,
  runTool,
  transcript,
} from "@/agent/engines/bridge";
import type { SubscriptionEngine, TurnRequest } from "@/agent/engines/types";
import { findExecutable } from "@/env";
import { describeError } from "@/errors";
import type { ProviderModel } from "@/shared/api";

// A Claude subscription, through the Claude Code app on this Mac and its login
// (like t3code). Claude Code runs the loop; the bot's own tools reach it through
// an in-process MCP server. Its built-in tools, the user's settings, CLAUDE.md
// and MCP servers are all left out, so a bot only acts through the app's tools,
// with the app's approvals and workspace limits.

const SERVER = "ngb";
/** Tool calls can wait on the human: approvals for 10 minutes, takeovers for 15. */
const TOOL_TIMEOUT_MS = 30 * 60_000;
const STATUS_TIMEOUT_MS = 15_000;
const SIGN_IN_HINT =
  "Run `claude auth login` in Terminal to sign in with your Claude subscription.";
const NOT_INSTALLED =
  "Claude Code isn't installed. Install it from claude.com/code, then sign in with `claude auth login`.";

/** How Claude Code says it isn't signed in. */
const SIGNED_OUT_ERROR = /\/login|not logged in|logged out|authenticat/iu;

const MODELS: ProviderModel[] = [
  { id: "default", label: "Recommended for your plan" },
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];

const run = promisify(execFile);

function claudePath() {
  const path = findExecutable("claude");
  if (!path) {
    throw new Error(NOT_INSTALLED);
  }
  return path;
}

/** A JSON Schema object as the zod shape the SDK's `tool()` takes. */
function zodShape(schema: Awaited<ReturnType<typeof inputJsonSchema>>) {
  const parsed = z.fromJSONSchema(schema);
  return parsed instanceof z.ZodObject ? parsed.shape : {};
}

const mcpContent = (part: ToolPart) =>
  part.type === "text"
    ? { type: "text" as const, text: part.text }
    : { type: "image" as const, data: part.base64, mimeType: part.mediaType };

/** The bot's tools as an in-process MCP server. `onCalled` hears each finished call. */
async function botServer(
  tools: ToolSet,
  signal: AbortSignal,
  onCalled: (name: string) => void
) {
  const definitions = await Promise.all(
    Object.entries(tools).map(async ([name, botTool]) =>
      sdkTool(
        name,
        descriptionOf(botTool, name),
        zodShape(await inputJsonSchema(botTool)),
        async (args) => {
          const outcome = await runTool(botTool, args, randomUUID(), signal);
          onCalled(name);
          return {
            content: outcome.parts.map(mcpContent),
            isError: outcome.isError,
          };
        }
      )
    )
  );
  return createSdkMcpServer({
    name: SERVER,
    tools: definitions,
    alwaysLoad: true,
    timeout: TOOL_TIMEOUT_MS,
  });
}

/** Options shared by turns and one-off answers: nothing from the user's own Claude Code setup. */
function baseOptions(model: string, instructions: string, cwd?: string) {
  return {
    pathToClaudeCodeExecutable: claudePath(),
    systemPrompt: instructions,
    model: model || "default",
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    cwd,
    env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "not-grok-bot" },
  };
}

/** Why a turn failed, in words the human can act on. */
function failure(message: Extract<SDKMessage, { type: "result" }>) {
  const detail =
    message.subtype === "success"
      ? message.result
      : message.errors.join("\n") || message.subtype;
  return SIGNED_OUT_ERROR.test(detail)
    ? `Claude Code isn't signed in. ${SIGN_IN_HINT}`
    : `Claude Code: ${detail}`;
}

export function createClaudeEngine(): SubscriptionEngine {
  return {
    async *stream(request: TurnRequest) {
      // After ask_user the bot waits for the human, so whatever it starts next is cut off.
      let waitingOnHuman = false;
      const server = await botServer(request.tools, request.signal, (name) => {
        waitingOnHuman ||= request.endsTurn.includes(name);
      });
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.signal.addEventListener("abort", abort, { once: true });
      const turn = query({
        prompt: transcript(request.messages),
        options: {
          ...baseOptions(request.model, request.instructions, request.cwd),
          mcpServers: { [SERVER]: server },
          allowedTools: Object.keys(request.tools).map(
            (name) => `mcp__${SERVER}__${name}`
          ),
          // Anything not allowed above is refused rather than asked about.
          permissionMode: "dontAsk",
          includePartialMessages: true,
          maxTurns: request.maxSteps,
          abortController: controller,
        },
      });
      const textBlocks = new Set<number>();
      try {
        for await (const message of turn) {
          if (waitingOnHuman) {
            break;
          }
          if (message.type === "stream_event") {
            const { event } = message;
            if (
              event.type === "content_block_start" &&
              event.content_block.type === "text"
            ) {
              textBlocks.add(event.index);
            } else if (
              event.type === "content_block_delta" &&
              event.delta.type === "text_delta"
            ) {
              yield { type: "text-delta", text: event.delta.text };
            } else if (
              event.type === "content_block_stop" &&
              textBlocks.delete(event.index)
            ) {
              yield { type: "text-end" };
            }
          } else if (
            message.type === "result" &&
            message.is_error &&
            !request.signal.aborted
          ) {
            throw new Error(failure(message));
          }
        }
      } finally {
        request.signal.removeEventListener("abort", abort);
        turn.close();
      }
    },

    async complete({ model, instructions, prompt }) {
      let answer = "";
      for await (const message of query({
        prompt,
        options: { ...baseOptions(model, instructions), maxTurns: 1 },
      })) {
        if (message.type === "result") {
          if (message.is_error || message.subtype !== "success") {
            throw new Error(failure(message));
          }
          answer = message.result;
        }
      }
      return answer;
    },

    async status() {
      const path = findExecutable("claude");
      if (!path) {
        return { state: "missing", hint: NOT_INSTALLED };
      }
      try {
        const { stdout } = await run(path, ["auth", "status", "--json"], {
          timeout: STATUS_TIMEOUT_MS,
        });
        const status = JSON.parse(stdout) as {
          loggedIn?: boolean;
          email?: string;
        };
        return status.loggedIn
          ? { state: "ready", account: status.email ?? null, models: MODELS }
          : { state: "signed-out", hint: SIGN_IN_HINT };
      } catch (error) {
        // `claude auth status` exits non-zero when signed out.
        return SIGNED_OUT_ERROR.test(describeError(error))
          ? { state: "signed-out", hint: SIGN_IN_HINT }
          : { state: "error", error: describeError(error) };
      }
    },
  };
}
