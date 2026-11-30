import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CopilotClient,
  CopilotSession,
  CreateSessionOptions,
  GetAuthStatusResponse,
  Model,
  SessionEvent,
  Tool,
  ToolResultObject,
} from "@microsoft/copilot-sdk";
import { shell } from "electron";
import type { ToolOutcome } from "@/agent/engines/bridge";
import {
  descriptionOf,
  inputJsonSchema,
  outgrown,
  runTool,
  TRANSCRIPT_RULES,
  transcript,
} from "@/agent/engines/bridge";
import { copilotFailure } from "@/agent/engines/failures";
import { runtimeEnv } from "@/agent/engines/runtime-env";
import type {
  SubscriptionEngine,
  TurnPart,
  TurnRequest,
} from "@/agent/engines/types";
import { keptThreads } from "@/agent/threads";
import { findExecutable } from "@/env";
import { describeError } from "@/errors";
import { log } from "@/logs";
import type { ProviderModel } from "@/shared/api";
import { lightCopilotModel } from "@/shared/models";
import type { Effort } from "@/shared/types";
import { EFFORTS } from "@/shared/types";

// A GitHub Copilot plan, through the Copilot CLI on this Mac and Copilot's SDK.
// Copilot runs the loop; the bot's own tools are handed over as the session's
// only tools. The SDK's "empty" mode starts with Copilot's optional features
// off (memory, skills, hooks, the cross-session store), and Copilot gets a home
// of its own inside the app's data, so none of the user's ~/.copilot settings,
// MCP servers, instructions or plugins reach a bot. The sign-in comes from the
// GitHub CLI when it's signed in, or from `copilot login` into that home.
//
// Each bot's chat keeps one session in that home, and later turns send only
// what's new in the chat. A new session starts, from the whole transcript,
// whenever the old one no longer matches the chat.

const NOT_INSTALLED =
  "GitHub Copilot CLI isn't installed. Install it with `brew install copilot-cli` (or `npm i -g @github/copilot`), then come back here to sign in.";
const SIGN_IN_HINT = "Sign in to GitHub Copilot with your GitHub account.";
const TOO_OLD =
  "This version of GitHub Copilot CLI doesn't work with Not Grok Bot. Update it with `brew upgrade copilot-cli`, then check again.";
const PROTOCOL_MISMATCH = /protocol version mismatch/iu;
/** Chats whose sessions are kept at once. */
const KEPT_SESSIONS = 64;

/** Copilot's own GitHub MCP server, which would sign in to GitHub for tools bots never get. */
const GITHUB_MCP = "github-mcp-server";
/** In "empty" mode Copilot reads its sign-in from its home, not the keychain, so `copilot login` must save it there too. */
const NO_KEYCHAIN = "COPILOT_DISABLE_KEYTAR";

const isEffort = (level: string): level is Effort =>
  EFFORTS.some((effort) => effort === level);

/** A tool's result as Copilot takes it: text for the model, and any images beside it. */
function toolResult({ parts, isError }: ToolOutcome): ToolResultObject {
  const text = parts.flatMap((part) =>
    part.type === "text" ? [part.text] : []
  );
  const images = parts.flatMap((part) =>
    part.type === "image"
      ? [
          {
            type: "image" as const,
            data: part.base64,
            mimeType: part.mediaType,
          },
        ]
      : []
  );
  return {
    textResultForLlm: text.join("\n") || (images.length > 0 ? "(image)" : ""),
    binaryResultsForLlm: images.length > 0 ? images : undefined,
    resultType: isError ? "failure" : "success",
  };
}

/** The turn running on a session now: its request, and who hears its tool calls and events. */
type Live = {
  request: TurnRequest;
  onCalled: (name: string) => void;
  onEvent: (event: SessionEvent) => void;
};

/** Where a session finds the turn running on it, which changes from turn to turn. */
type Turns = { live: Live | null };

/** The bot's tools as Copilot session tools. Each call runs the running turn's own tool. */
function sessionTools(request: TurnRequest, turns: Turns): Promise<Tool[]> {
  return Promise.all(
    Object.entries(request.tools).map(async ([name, botTool]) => ({
      name,
      description: descriptionOf(botTool, name),
      parameters: await inputJsonSchema(botTool),
      // The app's approvals and workspace limits apply inside each tool.
      skipPermission: true,
      // Copilot's tool search is off, so every tool is loaded up front.
      defer: "never" as const,
      // A bot's tool wins over a built-in of the same name (such as web_fetch).
      overridesBuiltInTool: true,
      // After ask_user the bot waits for the human, so Copilot stops there.
      isTerminal: request.endsTurn.includes(name),
      handler: async (args: unknown, invocation: { toolCallId: string }) => {
        const turn = turns.live;
        const outcome = await runTool(
          turn?.request.tools[name] ?? botTool,
          args,
          invocation.toolCallId,
          turn?.request.signal ?? AbortSignal.abort()
        );
        turn?.onCalled(name);
        return toolResult(outcome);
      },
    }))
  );
}

/** A session that knows only the bot: its instructions, its tools, its folder. */
function sessionOptions(
  request: TurnRequest,
  tools: Tool[],
  turns: Turns
): CreateSessionOptions {
  return {
    clientName: "not-grok-bot",
    model: request.model || undefined,
    workingDirectory: request.cwd,
    systemMessage: {
      mode: "replace",
      content: `${request.instructions}\n\n${TRANSCRIPT_RULES}`,
    },
    inference: {
      reasoningEffort: request.effort,
      // Summaries of its reasoning become the chat's thoughts.
      reasoningSummary: "detailed",
    },
    tools: {
      definitions: tools,
      availableTools: tools.map((tool) => `custom:${tool.name}`),
    },
    agents: { includedBuiltinAgents: [] },
    instructions: { skipCustomInstructions: true },
    mcp: { disabledServers: [GITHUB_MCP] },
    // Never compacted: a session that outgrows its use starts over instead (see outgrown).
    state: { infiniteSessions: { enabled: false } },
    // Anything that isn't one of the bot's tools is refused, not asked about.
    permissions: {
      onRequest: () => ({
        kind: "reject",
        feedback: "Only your own tools are available here.",
      }),
    },
    events: { streaming: true, onEvent: (event) => turns.live?.onEvent(event) },
  };
}

/** A chat's session, kept between turns. */
type Kept = {
  session: CopilotSession;
  /** The runtime holding it; a restarted one has none of the old sessions. */
  client: CopilotClient;
  /** What the session was started with: the model, effort, folder, instructions and tools. */
  setup: string;
  turns: Turns;
  /** Whether its last turn ran to the end, so it can carry on from there. */
  finished: boolean;
  /** The input tokens of its latest model call. */
  inputTokens: number;
};

/** A queue of a session's events that a turn reads as they arrive. */
function eventQueue() {
  const queue: SessionEvent[] = [];
  let ended = false;
  // Settled whenever something arrives; replaced once the reader has caught up.
  let arrived = Promise.withResolvers<void>();
  return {
    push(event: SessionEvent) {
      queue.push(event);
      arrived.resolve();
    },
    end() {
      ended = true;
      arrived.resolve();
    },
    async *[Symbol.asyncIterator]() {
      while (queue.length > 0 || !ended) {
        const next = queue.shift();
        if (next === undefined) {
          // biome-ignore lint/performance/noAwaitInLoops: waits for the next event.
          await arrived.promise;
          arrived = Promise.withResolvers<void>();
        } else {
          yield next;
        }
      }
    },
  };
}

type UsageData = Extract<SessionEvent, { type: "assistant.usage" }>["data"];

/**
 * What one model call used. A call that carries the human's prompt costs
 * premium requests (its model's multiplier); the follow-ups after tool calls
 * don't. Older versions don't say who started a call, so theirs count.
 */
const usageOf = (data: UsageData): TurnPart => ({
  type: "usage",
  inputTokens: data.inputTokens ?? 0,
  outputTokens: data.outputTokens ?? 0,
  premiumRequests:
    data.initiator === undefined || data.initiator === "user"
      ? (data.cost ?? 0)
      : 0,
});

/**
 * Turns a session's events into the turn's parts. Text and reasoning stream in
 * as deltas; a model that doesn't stream still sends the whole message. Each
 * model call also says what it used.
 */
function partsReader() {
  const reasoning = new Set<string>();
  const streamed = new Set<string>();
  return function* parts(event: SessionEvent): Generator<TurnPart> {
    switch (event.type) {
      case "assistant.reasoning_delta": {
        const { reasoningId, deltaContent } = event.data;
        if (!reasoning.has(reasoningId)) {
          reasoning.add(reasoningId);
          yield { type: "reasoning-start" };
        }
        yield { type: "reasoning-delta", text: deltaContent };
        break;
      }
      case "assistant.reasoning": {
        const { reasoningId, content } = event.data;
        if (!reasoning.delete(reasoningId)) {
          yield { type: "reasoning-start" };
          yield { type: "reasoning-delta", text: content };
        }
        yield { type: "reasoning-end" };
        break;
      }
      case "assistant.message_delta":
        streamed.add(event.data.messageId);
        yield { type: "text-delta", text: event.data.deltaContent };
        break;
      case "assistant.usage":
        yield usageOf(event.data);
        break;
      case "assistant.message": {
        const { messageId, content } = event.data;
        if (streamed.delete(messageId)) {
          yield { type: "text-end" };
        } else if (content) {
          yield { type: "text-delta", text: content };
          yield { type: "text-end" };
        }
        break;
      }
      default:
        break;
    }
  };
}

/** The efforts the app offers, of those a Copilot model takes. */
const effortsOf = (model: Model): Effort[] =>
  EFFORTS.filter((effort) =>
    (model.supportedReasoningEfforts ?? []).includes(effort)
  );

/** "Claude Sonnet 4.5 (1×)": Copilot's premium request multiplier, as its own picker shows it. */
function labelOf(model: Model) {
  const multiplier = model.billing?.multiplier;
  return multiplier === undefined
    ? model.name
    : `${model.name} (${multiplier}×)`;
}

function asProviderModel(model: Model): ProviderModel {
  const { defaultReasoningEffort } = model;
  return {
    id: model.id,
    label: labelOf(model),
    efforts: effortsOf(model),
    defaultEffort:
      defaultReasoningEffort && isEffort(defaultReasoningEffort)
        ? defaultReasoningEffort
        : undefined,
  };
}

/** Who the bots think as: the login, and where it came from when that's the GitHub CLI. */
function accountOf(auth: GetAuthStatusResponse) {
  if (!auth.login) {
    return null;
  }
  return auth.authType === "gh-cli" ? `${auth.login} (via gh)` : auth.login;
}

/** Single-quotes a value for zsh. */
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * A refused session call in the app's words. Copilot puts the same fields as a
 * `session.error` event's in the error's data when a request failed.
 */
function explained(error: unknown) {
  const data = isRecord(error) && isRecord(error.data) ? error.data : null;
  if (typeof data?.errorType !== "string") {
    return error;
  }
  return copilotFailure({
    errorType: data.errorType,
    errorCode: typeof data.errorCode === "string" ? data.errorCode : undefined,
    statusCode:
      typeof data.statusCode === "number" ? data.statusCode : undefined,
    message:
      typeof data.message === "string" ? data.message : describeError(error),
  });
}

/** The Copilot SDK loads with the first thing that thinks with Copilot, not with the app. */
const copilotSdk = () => import("@microsoft/copilot-sdk");
type CopilotSdk = Awaited<ReturnType<typeof copilotSdk>>;

export function createCopilotEngine(home: string, version: string) {
  let client: CopilotClient | null = null;

  /** The runtime for this Mac's Copilot CLI, started (and its home made) on first use. */
  function clientFor(sdk: CopilotSdk, path: string) {
    mkdirSync(home, { recursive: true });
    return new sdk.CopilotClient({
      mode: "empty",
      runtime: sdk.RuntimeConnection.forSpawnedStdio({
        path,
        baseDirectory: home,
        workingDirectory: home,
        // Only what Copilot needs: a GH_TOKEN or GITHUB_TOKEN exported in a
        // terminal would sign it in as someone else.
        env: runtimeEnv(process.env),
      }),
      clientInfo: {
        applicationName: "not-grok-bot",
        applicationVersion: version,
      },
      observability: { logLevel: "error" },
    });
  }

  /** Stops a runtime and forgets it, so the next use starts a fresh one. */
  function drop(stale: CopilotClient) {
    if (client === stale) {
      client = null;
    }
    void stale.forceStop().catch(() => undefined);
  }

  /**
   * A connected runtime. One that went away since (a crash, or the Mac slept
   * through it) is started again; a ping is how to tell.
   */
  async function connect(): Promise<CopilotClient> {
    const path = await findExecutable("copilot");
    if (!path) {
      throw new Error(NOT_INSTALLED);
    }
    // Loaded before looking at `client`, so two connects at once share one runtime.
    const sdk = await copilotSdk();
    const known = client;
    if (
      known &&
      (await known.ping().then(
        () => true,
        () => false
      ))
    ) {
      return known;
    }
    if (known) {
      drop(known);
    }
    client ??= clientFor(sdk, path);
    const fresh = client;
    try {
      await fresh.ping();
      return fresh;
    } catch (error) {
      drop(fresh);
      throw PROTOCOL_MISMATCH.test(describeError(error))
        ? new Error(TOO_OLD)
        : error;
    }
  }

  /** Lets a session go: Copilot's copy of it is deleted. */
  function forget({ session, client: owner }: Kept) {
    void session
      .disconnect()
      .then(() => owner.deleteSession(session.sessionId))
      .catch((error: unknown) =>
        log.warn(
          "copilot",
          `Couldn't delete a session: ${describeError(error)}`
        )
      );
  }

  const sessions = keptThreads<Kept>(KEPT_SESSIONS, forget);

  /** A new session for a turn, to start from the whole transcript. */
  async function openSession(
    copilot: CopilotClient,
    request: TurnRequest,
    setup: string
  ): Promise<Kept> {
    const turns: Turns = { live: null };
    const tools = await sessionTools(request, turns);
    const session = await copilot
      .createSession(sessionOptions(request, tools, turns))
      .catch((error: unknown) => {
        throw explained(error);
      });
    return {
      session,
      client: copilot,
      setup,
      turns,
      finished: false,
      inputTokens: 0,
    };
  }

  /** The chat's kept session and what's new for it, when the turn can carry on there. */
  function carryOn(
    copilot: CopilotClient,
    request: TurnRequest,
    setup: string,
    fresh: string
  ): { session: Kept; prompt: string } | null {
    const kept = request.thread ? sessions.get(request.thread.key) : undefined;
    const since = request.thread?.since;
    return kept?.client === copilot &&
      kept.setup === setup &&
      kept.finished &&
      since &&
      !outgrown(kept.inputTokens, setup.length + fresh.length)
      ? { session: kept, prompt: transcript(since, request.note) }
      : null;
  }

  /**
   * Reads a turn's events as its parts until the session is idle, and says
   * whether it got there. One cut off here (after ask_user, or past its
   * steps) may still be winding down, so its session isn't carried on.
   */
  async function* readTurn(
    current: Kept,
    events: ReturnType<typeof eventQueue>,
    request: TurnRequest,
    waitingOnHuman: () => boolean,
    stop: () => void
  ): AsyncGenerator<TurnPart, boolean> {
    const parts = partsReader();
    let steps = 0;
    for await (const event of events) {
      // Sub-agents are off, but their events would say so; only the bot's own count.
      if ("agentId" in event && event.agentId) {
        continue;
      }
      if (event.type === "assistant.usage") {
        current.inputTokens = event.data.inputTokens ?? 0;
      }
      if (event.type === "session.idle") {
        return true;
      }
      if (event.type === "session.error" && !request.signal.aborted) {
        throw copilotFailure(event.data);
      }
      if (event.type === "assistant.turn_start") {
        steps += 1;
        if (waitingOnHuman() || steps > request.maxSteps) {
          stop();
          return false;
        }
      } else if (!waitingOnHuman()) {
        yield* parts(event);
      }
    }
    return false;
  }

  async function* stream(request: TurnRequest): AsyncGenerator<TurnPart> {
    const copilot = await connect();
    const definitions = await Promise.all(
      Object.entries(request.tools).map(async ([name, botTool]) => [
        name,
        descriptionOf(botTool, name),
        await inputJsonSchema(botTool),
        request.endsTurn.includes(name),
      ])
    );
    const setup = JSON.stringify([
      request.model,
      request.effort,
      request.cwd,
      request.instructions,
      definitions,
    ]);
    const fresh = transcript(request.history, request.note);
    const key = request.thread?.key;
    /** A new session for the chat; its old one, if any, is let go. */
    const startOver = async () => {
      const opened = await openSession(copilot, request, setup);
      if (key) {
        sessions.set(key, opened);
      }
      return opened;
    };
    const carried = carryOn(copilot, request, setup, fresh);
    let current = carried?.session ?? (await startOver());
    current.finished = false;
    // After ask_user the bot waits for the human, so whatever it starts next is cut off.
    let waitingOnHuman = false;
    const events = eventQueue();
    const live: Live = {
      request,
      onCalled: (name) => {
        waitingOnHuman ||= request.endsTurn.includes(name);
      },
      onEvent: events.push,
    };
    current.turns.live = live;
    const stop = () => {
      void current.session.abort().catch(() => undefined);
      events.end();
    };
    request.signal.addEventListener("abort", stop, { once: true });
    /** Sends `prompt` on the current session, the way Copilot explains a refusal. */
    const send = (prompt: string) =>
      current.session.send({ prompt }).catch((error: unknown) => {
        throw explained(error);
      });
    try {
      // A stop while the session was starting came too early to hear; nothing is sent then.
      request.signal.throwIfAborted();
      await send(carried?.prompt ?? fresh).catch(async (error: unknown) => {
        if (!carried) {
          throw error;
        }
        // Copilot let the kept session go after all: start over on a new one.
        current.turns.live = null;
        current = await startOver();
        current.turns.live = live;
        await send(fresh);
      });
      const ranToEnd = yield* readTurn(
        current,
        events,
        request,
        () => waitingOnHuman,
        stop
      );
      // Stopped by the human: the run ends as stopped, like the other engines.
      request.signal.throwIfAborted();
      current.finished = ranToEnd;
    } finally {
      request.signal.removeEventListener("abort", stop);
      events.end();
      current.turns.live = null;
      if (key && !current.finished) {
        sessions.delete(key);
      } else if (!key) {
        forget(current);
      }
    }
  }

  const engine: SubscriptionEngine = {
    stream,

    async complete({ model, instructions, prompt }) {
      // The final message is the answer; any before it were progress notes.
      const messages = [""];
      for await (const part of stream({
        model,
        instructions,
        history: [],
        note: prompt,
        tools: {},
        endsTurn: [],
        maxSteps: 1,
        cwd: home,
        signal: new AbortController().signal,
      })) {
        if (part.type === "text-delta") {
          messages.push(`${messages.pop() ?? ""}${part.text}`);
        } else if (part.type === "text-end") {
          messages.push("");
        }
      }
      return messages.filter(Boolean).at(-1) ?? "";
    },

    async status() {
      if (!(await findExecutable("copilot"))) {
        return { state: "missing", hint: NOT_INSTALLED };
      }
      try {
        const copilot = await connect();
        const auth = await copilot.getAuthStatus();
        if (!auth.isAuthenticated) {
          // Copilot reads its sign-in when it starts, so the next check starts
          // afresh and sees one made in Terminal since.
          drop(copilot);
          return { state: "signed-out", hint: SIGN_IN_HINT };
        }
        // Asked fresh each time (the SDK's listModels caches), so a plan change shows.
        const { models, auto } = await copilot.rpc.models.list({});
        const usable = models.filter(
          (model) => model.id !== "auto" && model.policy?.state !== "disabled"
        );
        const light = lightCopilotModel(
          usable.map((model) => ({
            id: model.id,
            multiplier: model.billing?.multiplier,
            category: model.modelPickerCategory,
          }))
        );
        return {
          state: "ready",
          account: accountOf(auth),
          models: [
            // An empty ID lets Copilot pick, which is Auto when the plan has it.
            { id: "", label: auto ? "Auto" : "Copilot's default" },
            ...usable.map((model) => ({
              ...asProviderModel(model),
              light: model.id === light,
            })),
          ],
        };
      } catch (error) {
        return { state: "error", error: describeError(error) };
      }
    },
  };

  return {
    ...engine,

    /**
     * Copilot signs in from a terminal, so this opens one running `copilot
     * login` into the app's Copilot home. The script deletes itself once it starts.
     */
    async signIn(): Promise<{ ok: true } | { error: string }> {
      const path = await findExecutable("copilot");
      if (!path) {
        return { error: NOT_INSTALLED };
      }
      mkdirSync(home, { recursive: true });
      const script = join(
        tmpdir(),
        `sign-in-to-copilot-${randomUUID()}.command`
      );
      writeFileSync(
        script,
        [
          "#!/bin/zsh",
          "# Opened by Not Grok Bot to sign its GitHub Copilot in to your GitHub account.",
          'rm -f -- "$0"',
          `export COPILOT_HOME=${quoted(home)} ${NO_KEYCHAIN}=1`,
          `if ${quoted(path)} login; then`,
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

    close() {
      sessions.clear();
      if (client) {
        drop(client);
      }
    },
  };
}

export type CopilotEngine = ReturnType<typeof createCopilotEngine>;
