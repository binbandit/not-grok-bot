import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ModelInfo,
  SDKAssistantMessageError,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKRateLimitInfo,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ToolSet } from "ai";
import { shell } from "electron";
import { z } from "zod";
import type { ToolPart } from "@/agent/engines/bridge";
import {
  cacheMarked,
  descriptionOf,
  inputJsonSchema,
  runTool,
  TRANSCRIPT_RULES,
  transcriptBlocks,
} from "@/agent/engines/bridge";
import type { ClaudeSetup } from "@/agent/engines/claude-setup";
import {
  claudeSetup,
  fingerprintOf,
  masked,
} from "@/agent/engines/claude-setup";
import {
  claudeFailure,
  EngineFailure,
  SIGNED_OUT_ERROR,
} from "@/agent/engines/failures";
import { runtimeEnv } from "@/agent/engines/runtime-env";
import type {
  SubscriptionEngine,
  TurnPart,
  TurnRequest,
} from "@/agent/engines/types";
import { findExecutable } from "@/env";
import { describeError } from "@/errors";
import type { ProviderModel } from "@/shared/api";
import { lightClaudeModel } from "@/shared/models";
import type { Effort } from "@/shared/types";
import { EFFORTS } from "@/shared/types";

// A Claude subscription, through the Claude Code app on this Mac and its login
// (like t3code), or whatever connection the human set Claude Code up with (a
// gateway, Bedrock, an API key helper; see claude-setup.ts). Claude Code runs
// the loop; the bot's own tools reach it through an in-process MCP server. Its
// built-in tools, the rest of the user's settings, CLAUDE.md and MCP servers
// are all left out, so a bot only acts through the app's tools, with the app's
// approvals and workspace limits.
//
// Each turn is a new Claude Code session: resuming one would keep sessions in
// the user's own ~/.claude. So the chat goes in as one user message of text
// blocks, a line each, that only ever adds on at the end. Claude Code marks the
// last block for its cache, so the next turn's prompt, which starts with the
// same blocks, reads all of this one back from the cache.

const SERVER = "ngb";
/** Tool calls can wait on the human: approvals for 10 minutes, takeovers for 15. */
const TOOL_TIMEOUT_MS = 30 * 60_000;
const STATUS_TIMEOUT_MS = 15_000;
const SIGN_IN_HINT = "Sign in to Claude Code with your Claude plan.";
const EXPIRED_HINT =
  "Claude Code's sign-in has run out. Sign in again with your Claude plan.";
const NOT_INSTALLED =
  "Claude Code isn't installed. Install it from claude.com/code, then come back here to sign in.";
/** A connection's key turned away: signing in to the plan wouldn't help, since the key comes first. */
const refusedBy = (via: string) =>
  `${via} didn't accept Claude Code's key. Fix the key in Claude Code's settings, then try again.`;

/** What's offered when Claude Code can't list its models: its aliases, which always work. */
const FALLBACK_MODELS: ProviderModel[] = [
  { id: "default", label: "Recommended for your plan" },
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku", light: true },
];

async function claudePath() {
  const path = await findExecutable("claude");
  if (!path) {
    throw new Error(NOT_INSTALLED);
  }
  return path;
}

/**
 * Only what Claude Code needs to run: an API key, a base URL, Bedrock or
 * Vertex, or another config folder exported in a terminal the app was opened
 * from would bill something else. The connection the human set up for
 * Claude Code comes on top, from their own settings.
 */
const planEnv = () =>
  runtimeEnv(process.env, { CLAUDE_AGENT_SDK_CLIENT_APP: "not-grok-bot" });

/** The environment a run gets: the connection's keys never go on a command line. */
const runEnv = (setup: ClaudeSetup) => ({ ...planEnv(), ...setup.env });

/**
 * Claude Code's own switches for a bot's model calls. Every turn is a new
 * Claude Code session, and Claude Code would first ask the turn's model to
 * name it, a call the size of the chat that nobody ever sees; turning off its
 * "nonessential traffic" (titles, telemetry, update checks) stops that. The
 * bot's tools are always loaded, so its tool search (a placeholder tool on
 * every call) is off too. Background turns also get the output cap Claude
 * Code had before its newest models (32K a call, thinking included, instead
 * of 128K), so a turn nobody watches can't run away.
 */
const turnEnv = (setup: ClaudeSetup, background = false) => ({
  ...runEnv(setup),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  ENABLE_TOOL_SEARCH: "false",
  ...(background ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000" } : {}),
});

/** The credential helpers go in Claude Code's flag settings, so it runs and refreshes them as it would for the human. */
const helperSettings = ({ settings }: ClaudeSetup) =>
  Object.keys(settings).length > 0 ? { settings } : {};

const isEffort = (level: string): level is Effort =>
  EFFORTS.some((effort) => effort === level);

/**
 * Claude Code's SDK takes a good 60 ms to load, so it loads with the first
 * thing that thinks with Claude rather than holding up the app's start.
 */
const claudeSdk = () => import("@anthropic-ai/claude-agent-sdk");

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
  const { createSdkMcpServer, tool: sdkTool } = await claudeSdk();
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

/** Options shared by turns and one-off answers: of the user's own Claude Code setup, only its connection. */
async function baseOptions(
  model: string,
  instructions: string,
  setup: ClaudeSetup,
  cwd?: string
) {
  return {
    pathToClaudeCodeExecutable: await claudePath(),
    systemPrompt: instructions,
    model: model || "default",
    tools: [],
    // No skills of Claude Code's own (its bundled ones; the user's aren't
    // loaded without setting sources): bots use the app's skills.
    skills: [],
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    cwd,
    env: runEnv(setup),
    ...helperSettings(setup),
  };
}

type ResultMessage = Extract<SDKMessage, { type: "result" }>;

/**
 * Keeps what a turn's stream says about its API calls and the plan's limits,
 * since a failed result alone doesn't say when the plan resets. `onSignedOut`
 * hears when the failure was the login. A gateway that quotes the run's key
 * back has it masked before the words go anywhere.
 */
function failureWatch(setup: ClaudeSetup, onSignedOut: () => void) {
  let error: SDKAssistantMessageError | undefined;
  let limit: SDKRateLimitInfo | undefined;
  return {
    see(message: SDKMessage) {
      if (message.type === "rate_limit_event") {
        limit = message.rate_limit_info;
      } else if (message.type === "assistant" && message.error) {
        ({ error } = message);
      }
    },
    explain(message: ResultMessage) {
      const detail = masked(
        message.subtype === "success"
          ? message.result
          : message.errors.join("\n") || message.subtype,
        setup
      );
      const failure = claudeFailure({ detail, error, limit });
      if (failure.refusal !== "signed-out") {
        return failure;
      }
      onSignedOut();
      return setup.via
        ? new EngineFailure(refusedBy(setup.via), "signed-out")
        : failure;
    },
  };
}

/** What a turn's model calls used, from its result: every model, with cache reads and writes as input. */
function usageOf({ modelUsage }: ResultMessage): TurnPart {
  const models = Object.values(modelUsage ?? {});
  return {
    type: "usage",
    inputTokens: models.reduce(
      (sum, model) =>
        sum +
        model.inputTokens +
        model.cacheReadInputTokens +
        model.cacheCreationInputTokens,
      0
    ),
    outputTokens: models.reduce((sum, model) => sum + model.outputTokens, 0),
  };
}

/**
 * When the plan's five-hour window resets, from Claude Code's rate limit
 * news. Longer windows and refusals (a failure says those) are left out.
 */
function windowOf(info: SDKRateLimitInfo): TurnPart | null {
  return info.resetsAt &&
    info.status !== "rejected" &&
    (info.rateLimitType ?? "five_hour") === "five_hour"
    ? { type: "window", resetsAt: info.resetsAt * 1000, usedPercent: null }
    : null;
}

/** The open content blocks that reach the chat, by index: replies and thinking. */
type OpenBlocks = Map<number, "text" | "thinking">;

/** What a streamed API event adds to the chat: reply text, thinking (as summed up), or nothing. */
function turnPart(
  event: SDKPartialAssistantMessage["event"],
  blocks: OpenBlocks
): TurnPart | null {
  switch (event.type) {
    case "content_block_start": {
      const { type } = event.content_block;
      if (type === "text" || type === "thinking") {
        blocks.set(event.index, type);
      }
      return type === "thinking" ? { type: "reasoning-start" } : null;
    }
    case "content_block_delta":
      if (event.delta.type === "text_delta") {
        return { type: "text-delta", text: event.delta.text };
      }
      return event.delta.type === "thinking_delta"
        ? { type: "reasoning-delta", text: event.delta.thinking }
        : null;
    case "content_block_stop": {
      const ended = blocks.get(event.index);
      blocks.delete(event.index);
      if (!ended) {
        return null;
      }
      return { type: ended === "text" ? "text-end" : "reasoning-end" };
    }
    default:
      return null;
  }
}

/** A prompt stream of one message, which closes once Claude Code has it, as a string prompt would. */
const once = (message: SDKUserMessage): AsyncIterable<SDKUserMessage> => ({
  [Symbol.asyncIterator]: () => {
    const queue = [message];
    return {
      next: () => {
        const value = queue.shift();
        return Promise.resolve(
          value ? { done: false, value } : { done: true, value: undefined }
        );
      },
    };
  },
});

/** A prompt stream that never sends anything, for asking Claude Code about itself. */
const silence = (signal: AbortSignal): AsyncIterable<SDKUserMessage> => ({
  [Symbol.asyncIterator]: () => ({
    next: () =>
      new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => resolve({ done: true, value: undefined }),
          { once: true }
        )
      ),
  }),
});

const asProviderModel = (info: ModelInfo): ProviderModel => ({
  id: info.value,
  label: info.displayName,
  efforts: info.supportedEffortLevels?.filter(isEffort),
});

/**
 * The models the plan (or the gateway, with model discovery on) offers, with
 * the efforts each takes. They come with Claude Code's handshake, so no
 * prompt is sent.
 */
async function planModels(setup: ClaudeSetup): Promise<ProviderModel[]> {
  const { query } = await claudeSdk();
  const controller = new AbortController();
  const probe = query({
    prompt: silence(controller.signal),
    options: {
      ...(await baseOptions("", "", setup)),
      abortController: controller,
    },
  });
  const timeout = AbortSignal.timeout(STATUS_TIMEOUT_MS);
  try {
    const models = await Promise.race([
      probe.supportedModels(),
      new Promise<never>((_, reject) =>
        timeout.addEventListener("abort", () => reject(timeout.reason), {
          once: true,
        })
      ),
    ]);
    if (models.length === 0) {
      return FALLBACK_MODELS;
    }
    const listed = models.map(asProviderModel);
    const light = lightClaudeModel(listed);
    return listed.map((model) => ({ ...model, light: model.id === light }));
  } catch {
    // The plan works without the list; the aliases always resolve.
    return FALLBACK_MODELS;
  } finally {
    controller.abort();
    probe.close();
  }
}

type AuthStatus = { loggedIn?: boolean; email?: string; apiProvider?: string };

/** The clouds Claude Code can run on, as `auth status` names them; it knows of managed settings that pick one. */
const CLOUDS: Record<string, string> = {
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  foundry: "Microsoft Foundry",
};

/**
 * What `claude auth status --json` says. Signed out, it exits 1 but still
 * prints the JSON (and nothing on stderr), so the output counts either way.
 * A key in the connection's environment counts as signed in.
 */
function authStatus(path: string, setup: ClaudeSetup) {
  return new Promise<AuthStatus>((resolve, reject) => {
    execFile(
      path,
      ["auth", "status", "--json"],
      { timeout: STATUS_TIMEOUT_MS, env: runEnv(setup) },
      (error, stdout, stderr) => {
        try {
          resolve(JSON.parse(stdout) as AuthStatus);
        } catch {
          reject(error ?? new Error(stderr || "Claude Code said nothing."));
        }
      }
    );
  });
}

/** Single-quotes a value for zsh. */
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** NAME='value' pairs for `env`, quoted for zsh. */
const envAssignments = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([name, value]) => `${name}=${quoted(value)}`)
    .join(" ");

export function createClaudeEngine() {
  // `claude auth status` still says signed in after a login expires (or a
  // gateway stops taking a key); only a turn finds out. So the connection a
  // turn found refused is remembered until the human signs in again or
  // changes it.
  let refused: string | null = null;
  const watchFailures = (setup: ClaudeSetup) =>
    failureWatch(setup, () => {
      refused = fingerprintOf(setup);
    });

  const engine: SubscriptionEngine = {
    async *stream(request: TurnRequest) {
      // After ask_user (or nothing_to_report) the bot waits for the human, so
      // Claude Code is stopped before it asks the model what's next: a call
      // over the whole turn whose answer nobody would see.
      let waitingOnHuman = false;
      let stop: (() => void) | null = null;
      const server = await botServer(request.tools, request.signal, (name) => {
        if (request.endsTurn.includes(name) && !waitingOnHuman) {
          waitingOnHuman = true;
          stop?.();
        }
      });
      const [{ query }, setup] = await Promise.all([
        claudeSdk(),
        claudeSetup(),
      ]);
      // A Stop during that await has already fired, so the listener below
      // would never hear it and the query would start anyway.
      request.signal.throwIfAborted();
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.signal.addEventListener("abort", abort, { once: true });
      const turn = query({
        prompt: once({
          type: "user",
          message: {
            role: "user",
            content: cacheMarked(
              transcriptBlocks(request.history, request.note)
            ),
          },
          parent_tool_use_id: null,
        }),
        options: {
          ...(await baseOptions(
            request.model,
            `${request.instructions}\n\n${TRANSCRIPT_RULES}`,
            setup,
            request.cwd
          )),
          env: turnEnv(setup, request.background),
          effort: request.effort,
          mcpServers: { [SERVER]: server },
          allowedTools: Object.keys(request.tools).map(
            (name) => `mcp__${SERVER}__${name}`
          ),
          // Anything not allowed above is refused rather than asked about.
          permissionMode: "dontAsk",
          // Claude decides when to think (as Claude Code does by default), and
          // shares a summary of it for the chat's thoughts. Without asking,
          // recent models leave the thinking out.
          thinking: { type: "adaptive", display: "summarized" },
          includePartialMessages: true,
          maxTurns: request.maxSteps,
          abortController: controller,
        },
      });
      stop = () => {
        void turn.interrupt().catch(() => undefined);
      };
      const blocks: OpenBlocks = new Map();
      const failures = watchFailures(setup);
      try {
        for await (const message of turn) {
          failures.see(message);
          if (message.type === "result") {
            yield usageOf(message);
            // Stopped on purpose after ask_user: the turn did its job.
            if (
              message.is_error &&
              !request.signal.aborted &&
              !waitingOnHuman
            ) {
              throw failures.explain(message);
            }
            break;
          }
          if (message.type === "rate_limit_event") {
            const window = windowOf(message.rate_limit_info);
            if (window) {
              yield window;
            }
          } else if (message.type === "stream_event" && !waitingOnHuman) {
            // Whatever it starts after ask_user is cut off.
            const part = turnPart(message.event, blocks);
            if (part) {
              yield part;
            }
          }
        }
      } finally {
        request.signal.removeEventListener("abort", abort);
        turn.close();
      }
    },

    async complete({ model, instructions, prompt }) {
      const [{ query }, setup] = await Promise.all([
        claudeSdk(),
        claudeSetup(),
      ]);
      let answer = "";
      const failures = watchFailures(setup);
      for await (const message of query({
        prompt,
        options: {
          ...(await baseOptions(model, instructions, setup)),
          env: turnEnv(setup),
          maxTurns: 1,
        },
      })) {
        failures.see(message);
        if (message.type === "result") {
          if (message.is_error || message.subtype !== "success") {
            throw failures.explain(message);
          }
          answer = message.result;
        }
      }
      return answer;
    },

    async status() {
      const path = await findExecutable("claude");
      if (!path) {
        return { state: "missing", hint: NOT_INSTALLED };
      }
      // The human looking is the cue to read their login shell again too.
      const setup = await claudeSetup({ fresh: true });
      try {
        const status = await authStatus(path, setup);
        if (!status.loggedIn) {
          return { state: "signed-out", hint: SIGN_IN_HINT };
        }
        const via = CLOUDS[status.apiProvider ?? ""] ?? setup.via;
        if (refused === fingerprintOf(setup)) {
          return via
            ? { state: "error", error: refusedBy(via) }
            : { state: "signed-out", hint: EXPIRED_HINT };
        }
        return {
          state: "ready",
          account: via ?? status.email ?? null,
          models: await planModels(setup),
          ...(via ? { via } : {}),
        };
      } catch (error) {
        const said = masked(describeError(error), setup);
        // Older versions only said so in words.
        return SIGNED_OUT_ERROR.test(said)
          ? { state: "signed-out", hint: SIGN_IN_HINT }
          : { state: "error", error: said };
      }
    },
  };

  return {
    ...engine,

    /**
     * Claude Code signs in from a terminal, so this opens one running
     * `claude auth login`. The script deletes itself once it starts.
     */
    async signIn(): Promise<{ ok: true } | { error: string }> {
      const path = await findExecutable("claude");
      if (!path) {
        return { error: NOT_INSTALLED };
      }
      // Whether the new login works is up to the next turn.
      refused = null;
      const script = join(
        tmpdir(),
        `sign-in-to-claude-${randomUUID()}.command`
      );
      writeFileSync(
        script,
        [
          "#!/bin/zsh",
          "# Opened by Not Grok Bot to sign Claude Code in to your Claude plan.",
          'rm -f -- "$0"',
          // The environment turns get, so the login lands where they look,
          // less the connection's keys, which never go in a file.
          `if env -i ${envAssignments(planEnv())} ${quoted(path)} auth login --claudeai; then`,
          "  echo",
          '  echo "Signed in. You can close this window and go back to Not Grok Bot."',
          "fi",
          "",
        ].join("\n"),
        { mode: 0o755 }
      );
      // .command files open in Terminal (or whichever app the user picked for them).
      const failed = await shell.openPath(script);
      return failed ? { error: failed } : { ok: true };
    },
  };
}

export type ClaudeEngine = ReturnType<typeof createClaudeEngine>;
