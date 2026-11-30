import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shell } from "electron";
import type { ToolPart } from "@/agent/engines/bridge";
import {
  descriptionOf,
  inputJsonSchema,
  outgrown,
  runTool,
  TRANSCRIPT_RULES,
  transcript,
} from "@/agent/engines/bridge";
import type {
  CodexModel,
  CodexServer,
  Notification,
  ToolCall,
} from "@/agent/engines/codex-server";
import { startCodexServer } from "@/agent/engines/codex-server";
import type { CodexTurnError } from "@/agent/engines/failures";
import { codexFailure } from "@/agent/engines/failures";
import type {
  SubscriptionEngine,
  TurnPart,
  TurnRequest,
} from "@/agent/engines/types";
import { keptThreads } from "@/agent/threads";
import { findExecutable } from "@/env";
import { describeError } from "@/errors";
import type { ProviderModel } from "@/shared/api";
import { lightCodexModel } from "@/shared/models";
import type { Effort } from "@/shared/types";
import { EFFORTS } from "@/shared/types";

// A ChatGPT subscription, through the Codex app on this Mac (like t3code). Codex
// runs the loop; the bot's own tools are handed over as dynamic tools. Codex
// gets a home of its own inside the app's data, with its shell, plugins, web
// search and skills off and none of the user's MCP servers or AGENTS.md. What Codex can't
// switch off (its sub-agents, a read-only apply_patch) runs in a read-only
// sandbox, and the bot is told not to use it. Signing in happens once.
//
// Each bot's chat keeps one ephemeral thread (Codex holds it in memory, never
// on disk), and later turns send only what's new in the chat, so Codex reads
// the rest from its prompt cache. A new thread starts, from the whole
// transcript, whenever the old one no longer matches the chat.

const NOT_INSTALLED =
  "Codex isn't installed. Install it with `brew install codex` (or `npm i -g @openai/codex`), then come back here to sign in.";
const SIGN_IN_HINT = "Sign in with your ChatGPT account to use your plan.";
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
/** Chats whose threads Codex keeps in memory at once. */
const KEPT_THREADS = 64;
/** How long a turn cut off after ask_user gets to wind down before the thread is let go. */
const WIND_DOWN_MS = 5000;

const CONFIG = `# Written by Not Grok Bot. Bots act only through the app's own tools.
web_search = "disabled"
# Every model call carries what Codex adds, so nothing a bot doesn't use: the
# app's own prompt already has the bot's folder and the time, and its tools
# don't run in Codex's sandbox, so Codex's word on it would only mislead.
include_permissions_instructions = false
include_environment_context = false
include_apps_instructions = false
include_collaboration_mode_instructions = false

# Bots ask the human with ask_user, which waits for the answer in the chat.
[tools.experimental_request_user_input]
enabled = false

[agents]
enabled = false

[features]
shell_tool = false
image_generation = false
goals = false
plugins = false
remote_plugin = false
apps = false
browser_use = false
computer_use = false
in_app_browser = false
skill_search = false
memories = false
skill_mcp_dependency_install = false
sleep_tool = false
view_image = false

# The bot's tools run inside Codex's code-mode exec, which by default hands
# back to the model after 30 seconds, and the model then polls with wait,
# each poll a model call over the whole thread. A tool can wait on the human
# for an approval (10 minutes) or a takeover (15), so exec waits up to 30.
[features.code_mode]
default_exec_yield_time_ms = 1800000

# Codex finds skills on its own: the user's ~/.agents/skills, the repo's, and
# ones it bundles. Bots use the app's skills, so Codex's aren't listed for the
# model (or its bundled ones loaded). skip_host_skill_discovery doesn't stop
# this yet (Codex 0.172).
[skills]
include_instructions = false

[skills.bundled]
enabled = false
`;

/** Added to every bot's instructions: Codex still offers a few tools of its own. */
const CODEX_RULES =
  "Act only through your own tools: write files with write_file or edit_file (not apply_patch) and run commands with run_command. Never wait or poll for a teammate: end your turn, and their reply arrives as a new message.";

const codexContent = (part: ToolPart) =>
  part.type === "text"
    ? { type: "inputText" as const, text: part.text }
    : {
        type: "inputImage" as const,
        imageUrl: `data:${part.mediaType};base64,${part.base64}`,
      };

/** A queue that a turn reads as notifications arrive. */
function channel<T>() {
  const queue: T[] = [];
  let ended: Error | true | null = null;
  // Settled whenever something arrives; replaced once the reader has caught up.
  let arrived = Promise.withResolvers<void>();
  return {
    push(value: T) {
      queue.push(value);
      arrived.resolve();
    },
    end(error?: Error) {
      ended ??= error ?? true;
      arrived.resolve();
    },
    async *[Symbol.asyncIterator]() {
      while (queue.length > 0 || !ended) {
        const next = queue.shift();
        if (next === undefined) {
          // biome-ignore lint/performance/noAwaitInLoops: waits for the next notification.
          await arrived.promise;
          arrived = Promise.withResolvers<void>();
        } else {
          yield next;
        }
      }
      if (ended instanceof Error) {
        throw ended;
      }
    },
  };
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

/** What a notification adds to the chat: reply text, reasoning (as summed up), or nothing. */
function turnPart(
  method: string,
  params: Record<string, unknown>
): TurnPart | null {
  const item = record(params.item);
  const delta = typeof params.delta === "string" ? params.delta : null;
  switch (method) {
    case "item/agentMessage/delta":
      return delta === null ? null : { type: "text-delta", text: delta };
    case "item/reasoning/summaryTextDelta":
      return delta === null ? null : { type: "reasoning-delta", text: delta };
    // A summary comes in parts, each usually a bold title and a paragraph.
    case "item/reasoning/summaryPartAdded":
      return typeof params.summaryIndex === "number" && params.summaryIndex > 0
        ? { type: "reasoning-delta", text: "\n\n" }
        : null;
    case "item/started":
      return item.type === "reasoning" ? { type: "reasoning-start" } : null;
    case "item/completed":
      return item.type === "agentMessage"
        ? { type: "text-end" }
        : item.type === "reasoning"
          ? { type: "reasoning-end" }
          : null;
    default:
      return null;
  }
}

const count = (value: unknown) => (typeof value === "number" ? value : 0);

/** A thread's tokens so far, from `thread/tokenUsage/updated`. */
function tokensOf(params: Record<string, unknown>) {
  const total = record(record(params.tokenUsage).total);
  return { input: count(total.inputTokens), output: count(total.outputTokens) };
}

/** The plan's current window (the shorter, primary one when the update has it), from `account/rateLimits/updated`. */
function windowOf(params: Record<string, unknown>): TurnPart | null {
  const limits = record(params.rateLimits);
  const window = record(limits.primary ?? limits.secondary);
  return typeof window.resetsAt === "number"
    ? {
        type: "window",
        resetsAt: window.resetsAt * 1000,
        usedPercent:
          typeof window.usedPercent === "number" ? window.usedPercent : null,
      }
    : null;
}

/**
 * What Codex says about the plan as a turn goes: the thread's tokens so far
 * (passed on as what's new since the last report) and the account's limits.
 */
function planReader() {
  let counted = { input: 0, output: 0 };
  return (method: string, params: Record<string, unknown>): TurnPart | null => {
    if (method === "thread/tokenUsage/updated") {
      const tokens = tokensOf(params);
      const part: TurnPart = {
        type: "usage",
        inputTokens: Math.max(0, tokens.input - counted.input),
        outputTokens: Math.max(0, tokens.output - counted.output),
      };
      counted = tokens;
      return part;
    }
    return method === "account/rateLimits/updated" ? windowOf(params) : null;
  };
}

/** The turn a notification is about, when it says. */
function turnOf(params: Record<string, unknown>) {
  const { id } = record(params.turn);
  if (typeof params.turnId === "string") {
    return params.turnId;
  }
  return typeof id === "string" ? id : null;
}

/** The input tokens of a thread's latest model call, from `thread/tokenUsage/updated`. */
const lastInputOf = (params: Record<string, unknown>) =>
  count(record(record(params.tokenUsage).last).inputTokens);

/** A chat's thread, kept between turns. */
type Kept = {
  id: string;
  /** The server holding it; a restarted Codex has none of the old threads. */
  server: CodexServer;
  /** What the thread was started with: the model, folder, instructions and tools. */
  setup: string;
  /** Whether its last turn finished, so it can carry on from there. */
  finished: boolean;
  /** The input tokens of its latest model call. */
  inputTokens: number;
};

/** A failed turn's error, as Codex reports it in notifications. */
function turnError(value: unknown, fallback: string): CodexTurnError {
  const error = record(value);
  return {
    message: typeof error.message === "string" ? error.message : fallback,
    codexErrorInfo: error.codexErrorInfo,
  };
}

/** The efforts the app offers, of those a Codex model takes ("ultra" means sub-agents, which bots don't get). */
const effortsOf = (model: CodexModel): Effort[] =>
  EFFORTS.filter((effort) =>
    (model.supportedReasoningEfforts ?? []).some(
      (option) => option.reasoningEffort === effort
    )
  );

const isEffort = (level: string): level is Effort =>
  EFFORTS.some((effort) => effort === level);

function asProviderModel(model: CodexModel, label: string): ProviderModel {
  return {
    id: model.id,
    label,
    efforts: effortsOf(model),
    defaultEffort:
      model.defaultReasoningEffort && isEffort(model.defaultReasoningEffort)
        ? model.defaultReasoningEffort
        : undefined,
  };
}

type SignIn = { ok: true } | { error: string };

export function createCodexEngine(home: string, version: string) {
  let server: CodexServer | null = null;
  let starting: Promise<CodexServer> | null = null;

  /** The running app-server, started (and its home written) on first use. */
  function connect(): Promise<CodexServer> {
    if (server && !server.exited) {
      return Promise.resolve(server);
    }
    starting ??= (async () => {
      const command = await findExecutable("codex");
      if (!command) {
        throw new Error(NOT_INSTALLED);
      }
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "config.toml"), CONFIG);
      const started = startCodexServer(command, home);
      await started.request("initialize", {
        clientInfo: { name: "not_grok_bot", title: "Not Grok Bot", version },
        capabilities: { experimentalApi: true },
      });
      started.notify("initialized");
      server = started;
      return started;
    })().finally(() => {
      starting = null;
    });
    return starting;
  }

  /** Why a turn failed. A used-up plan is worth a look at the account's limits, to say when it resets. */
  async function failure(codex: CodexServer, error: CodexTurnError) {
    const limits =
      error.codexErrorInfo === "usageLimitExceeded"
        ? await codex
            .request("account/rateLimits/read", undefined)
            .then(({ rateLimits }) => rateLimits)
            .catch(() => null)
        : null;
    return codexFailure(error, limits);
  }

  const threads = keptThreads<Kept>(KEPT_THREADS, (kept) => {
    void kept.server
      .request("thread/unsubscribe", { threadId: kept.id })
      .catch(() => undefined);
  });

  /** A bot's tools as Codex's dynamic tools. */
  const toolsOf = (request: TurnRequest) =>
    Promise.all(
      Object.entries(request.tools).map(async ([name, botTool]) => ({
        type: "function" as const,
        name,
        description: descriptionOf(botTool, name),
        inputSchema: await inputJsonSchema(botTool),
      }))
    );

  /** A new thread for a turn, started from the whole transcript. */
  async function startThread(
    codex: CodexServer,
    request: TurnRequest,
    dynamicTools: Awaited<ReturnType<typeof toolsOf>>,
    setup: string
  ): Promise<Kept> {
    const { thread } = await codex.request("thread/start", {
      model: request.model || null,
      cwd: request.cwd,
      approvalPolicy: "never",
      sandbox: "read-only",
      baseInstructions: `${request.instructions}\n\n${CODEX_RULES}\n\n${TRANSCRIPT_RULES}`,
      ephemeral: true,
      dynamicTools,
    });
    return {
      id: thread.id,
      server: codex,
      setup,
      finished: false,
      inputTokens: 0,
    };
  }

  /** The chat's kept thread and what's new for it, when the turn can carry on there. */
  function carryOn(
    codex: CodexServer,
    request: TurnRequest,
    setup: string,
    fresh: string
  ): { thread: Kept; input: string } | null {
    const kept = request.thread ? threads.get(request.thread.key) : undefined;
    const since = request.thread?.since;
    return kept?.server === codex &&
      kept.setup === setup &&
      kept.finished &&
      since &&
      !outgrown(kept.inputTokens, setup.length + fresh.length)
      ? { thread: kept, input: transcript(since, request.note) }
      : null;
  }

  /**
   * Reads a turn's notifications as its parts until it completes, and says
   * whether it did. After ask_user the bot waits for the human, so whatever
   * Codex starts next is cut off, but heard out to its end, so the thread is
   * ready for the next turn.
   */
  async function* readTurn(
    codex: CodexServer,
    thread: Kept,
    turnId: string,
    events: ReturnType<typeof channel<Notification>>,
    waitingOnHuman: () => boolean
  ): AsyncGenerator<TurnPart, boolean> {
    const readPlan = planReader();
    let cutOff = false;
    for await (const { method, params } of events) {
      // A kept thread's earlier turn can still be winding down.
      const about = turnOf(params);
      if (about && about !== turnId) {
        continue;
      }
      if (waitingOnHuman() && method === "item/started" && !cutOff) {
        cutOff = true;
        void codex
          .request("turn/interrupt", { threadId: thread.id, turnId })
          .catch(() => undefined);
        setTimeout(() => events.end(), WIND_DOWN_MS);
      }
      if (method === "thread/tokenUsage/updated") {
        thread.inputTokens = lastInputOf(params);
      }
      const part = turnPart(method, params) ?? readPlan(method, params);
      if (part) {
        if (!cutOff || part.type === "usage" || part.type === "window") {
          yield part;
        }
      } else if (await ends(codex, method, params, cutOff)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether a notification ends the turn; one that fails it throws why. A
   * turn cut off after ask_user did its job, so however it winds down is fine.
   */
  async function ends(
    codex: CodexServer,
    method: string,
    params: Record<string, unknown>,
    cutOff: boolean
  ) {
    if (method === "error" && params.willRetry === false && !cutOff) {
      throw await failure(
        codex,
        turnError(params.error, "something went wrong")
      );
    }
    if (method !== "turn/completed") {
      return false;
    }
    const done = record(params.turn);
    if (done.status === "failed" && !cutOff) {
      throw await failure(codex, turnError(done.error, "the turn failed"));
    }
    return true;
  }

  async function* stream(request: TurnRequest): AsyncGenerator<TurnPart> {
    const codex = await connect();
    const dynamicTools = await toolsOf(request);
    const setup = JSON.stringify([
      request.model,
      request.cwd,
      request.instructions,
      dynamicTools,
    ]);
    const fresh = transcript(request.history, request.note);
    const key = request.thread?.key;
    /** A new thread for the chat; its old one, if any, is let go. */
    const startOver = async () => {
      const started = await startThread(codex, request, dynamicTools, setup);
      if (key) {
        threads.set(key, started);
      }
      return started;
    };
    const carried = carryOn(codex, request, setup, fresh);
    let thread = carried?.thread ?? (await startOver());
    thread.finished = false;
    // After ask_user the bot waits for the human (see readTurn).
    let waitingOnHuman = false;
    const events = channel<Notification>();
    // The account's rate limits aren't the thread's, so they're heard server-wide.
    const unlisten = codex.listen((notification) => {
      if (notification.method === "account/rateLimits/updated") {
        events.push(notification);
      }
    });
    const listener = {
      notify: (notification: Notification) => events.push(notification),
      fail: (error: Error) => events.end(error),
      call: async (call: ToolCall) => {
        const botTool = request.tools[call.tool];
        const outcome = botTool
          ? await runTool(botTool, call.arguments, call.callId, request.signal)
          : {
              parts: [
                { type: "text" as const, text: `No tool named ${call.tool}.` },
              ],
              isError: true,
            };
        if (request.endsTurn.includes(call.tool) && !waitingOnHuman) {
          waitingOnHuman = true;
          // Once Codex has the result, it would ask the model what's next,
          // a call over the whole thread whose answer nobody sees: the turn
          // stops there instead (readTurn hears it wind down).
          setImmediate(() => {
            if (turnId) {
              void codex
                .request("turn/interrupt", { threadId: thread.id, turnId })
                .catch(() => undefined);
            }
          });
        }
        return {
          contentItems: outcome.parts.map(codexContent),
          success: !outcome.isError,
        };
      },
    };
    let detach = codex.attach(thread.id, listener);
    let turnId: string | null = null;
    /** Stops the turn on Codex (once it has one) and ends the stream here. */
    const interrupt = () => {
      if (turnId) {
        void codex
          .request("turn/interrupt", { threadId: thread.id, turnId })
          .catch(() => undefined);
      }
      events.end();
    };
    request.signal.addEventListener("abort", interrupt, { once: true });
    /** Starts this turn on `on` with `text`: what's new, or the whole transcript. */
    const startTurn = (on: Kept, text: string) =>
      codex.request("turn/start", {
        threadId: on.id,
        input: [{ type: "text", text, text_elements: [] }],
        effort: request.effort ?? null,
        // Summaries of its reasoning become the chat's thoughts.
        summary: "auto",
      });
    // From here on the thread detaches however it ends, even if no turn starts.
    try {
      // A Stop while the thread started came before the listener; no turn then.
      request.signal.throwIfAborted();
      const started = await startTurn(thread, carried?.input ?? fresh).catch(
        async (error: unknown) => {
          if (!carried) {
            throw error;
          }
          // Codex let the kept thread go after all: start over on a new one.
          detach();
          thread = await startOver();
          detach = codex.attach(thread.id, listener);
          return startTurn(thread, fresh);
        }
      );
      turnId = started.turn.id;
      // A stop while the turn was starting couldn't interrupt it yet.
      if (request.signal.aborted) {
        interrupt();
      }
      const ranToEnd = yield* readTurn(
        codex,
        thread,
        turnId,
        events,
        () => waitingOnHuman
      );
      // A turn the human stopped, or one that never wound down, may have left
      // the thread anywhere; the next one starts over.
      thread.finished = ranToEnd && !request.signal.aborted;
    } finally {
      request.signal.removeEventListener("abort", interrupt);
      detach();
      unlisten();
      if (key && !thread.finished) {
        threads.delete(key);
      } else if (!key) {
        void codex
          .request("thread/unsubscribe", { threadId: thread.id })
          .catch(() => undefined);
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
      if (!(await findExecutable("codex"))) {
        return { state: "missing", hint: NOT_INSTALLED };
      }
      try {
        const codex = await connect();
        const { account } = await codex.request("account/read", {
          refreshToken: false,
        });
        if (!account) {
          return { state: "signed-out", hint: SIGN_IN_HINT };
        }
        const { data } = await codex.request("model/list", {});
        const models = data.filter((model) => !model.hidden);
        const fallback = models.find((model) => model.isDefault);
        const light = lightCodexModel(models);
        return {
          state: "ready",
          account:
            account.type === "chatgpt"
              ? [account.email, account.planType].filter(Boolean).join(" · ")
              : null,
          models: [
            // An empty ID follows whatever Codex picks, with that model's efforts.
            fallback
              ? { ...asProviderModel(fallback, "Codex's default"), id: "" }
              : { id: "", label: "Codex's default" },
            ...models.map((model) => ({
              ...asProviderModel(
                model,
                model.isDefault
                  ? `${model.displayName} (default)`
                  : model.displayName
              ),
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

    /** Opens ChatGPT's sign-in page and waits for Codex to hear back. */
    async signIn(): Promise<SignIn> {
      try {
        const codex = await connect();
        const login = await codex.request("account/login/start", {
          type: "chatgpt",
        });
        const finished = new Promise<SignIn>((resolve) => {
          const done = (result: SignIn) => {
            clearTimeout(timer);
            stop();
            resolve(result);
          };
          const timer = setTimeout(
            () => done({ error: "Sign-in timed out. Try again." }),
            SIGN_IN_TIMEOUT_MS
          );
          const stop = codex.listen(({ method, params }) => {
            if (
              method === "account/login/completed" &&
              params.loginId === login.loginId
            ) {
              done(
                params.success === true
                  ? { ok: true }
                  : { error: String(params.error ?? "Sign-in didn't finish.") }
              );
            }
          });
          // Codex going away mid-sign-in would otherwise leave the human waiting for the timeout.
          void codex.closed.then((error) =>
            done({ error: `Sign-in stopped. ${error.message}` })
          );
        });
        await shell.openExternal(login.authUrl);
        return await finished;
      } catch (error) {
        return { error: describeError(error) };
      }
    },

    /** Signs out of ChatGPT (Codex also revokes the tokens), so another account can sign in. */
    async signOut(): Promise<SignIn> {
      try {
        const codex = await connect();
        await codex.request("account/logout", undefined);
        return { ok: true };
      } catch (error) {
        return { error: describeError(error) };
      }
    },

    close() {
      threads.clear();
      server?.close();
    },
  };
}

export type CodexEngine = ReturnType<typeof createCodexEngine>;
