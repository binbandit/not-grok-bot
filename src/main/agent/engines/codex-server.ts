import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { CodexRateLimits } from "@/agent/engines/failures";
import { runtimeEnv } from "@/agent/engines/runtime-env";
import { log } from "@/logs";

// `codex app-server` speaks JSON-RPC over stdio, one message per line. Only the
// methods the app uses are typed here (from `codex app-server generate-ts`).

export type CodexAccount =
  | { type: "chatgpt"; email: string | null; planType: string }
  | { type: "apiKey" | "amazonBedrock" | "gcp" };

export type CodexModel = {
  id: string;
  displayName: string;
  /** How Codex sums the model up ("Fast and affordable model for easier tasks"). */
  description?: string;
  /** The model Codex suggests moving to, for one it has superseded. */
  upgrade?: string | null;
  hidden: boolean;
  isDefault: boolean;
  /**
   * Codex's efforts are open-ended strings, such as "ultra" beyond the usual
   * ones. Versions from before efforts leave both out.
   */
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  defaultReasoningEffort?: string;
};

type DynamicTool = {
  type: "function";
  name: string;
  description: string;
  inputSchema: unknown;
};

type Methods = {
  initialize: {
    params: {
      clientInfo: { name: string; title: string; version: string };
      capabilities: { experimentalApi: boolean };
    };
    result: unknown;
  };
  "account/read": {
    params: { refreshToken: boolean };
    result: { account: CodexAccount | null };
  };
  "account/login/start": {
    params: { type: "chatgpt" };
    result: { type: "chatgpt"; loginId: string; authUrl: string };
  };
  "account/logout": { params: undefined; result: unknown };
  "account/rateLimits/read": {
    params: undefined;
    result: { rateLimits: CodexRateLimits };
  };
  "model/list": {
    params: Record<string, never>;
    result: { data: CodexModel[] };
  };
  "thread/start": {
    params: {
      model: string | null;
      cwd: string | null;
      approvalPolicy: "never";
      sandbox: "read-only";
      baseInstructions: string;
      ephemeral: true;
      dynamicTools: DynamicTool[];
    };
    result: { thread: { id: string } };
  };
  "turn/start": {
    params: {
      threadId: string;
      input: { type: "text"; text: string; text_elements: [] }[];
      /** Null keeps the model's default. */
      effort: string | null;
      /** How much of its reasoning the model sums up; "auto" is the most the model offers. */
      summary: "auto" | "concise" | "detailed" | "none";
    };
    result: { turn: { id: string } };
  };
  "turn/interrupt": {
    params: { threadId: string; turnId: string };
    result: unknown;
  };
  /** Lets a thread go; an ephemeral one is gone from Codex's memory once nobody listens to it. */
  "thread/unsubscribe": {
    params: { threadId: string };
    result: { status: "notLoaded" | "notSubscribed" | "unsubscribed" };
  };
};

export type ToolCall = {
  threadId: string;
  callId: string;
  tool: string;
  arguments: unknown;
};

export type ToolCallResult = {
  contentItems: (
    | { type: "inputText"; text: string }
    | { type: "inputImage"; imageUrl: string }
  )[];
  success: boolean;
};

export type Notification = { method: string; params: Record<string, unknown> };

/** What one thread listens for: its notifications, its tool calls, and the server going away. */
type ThreadListener = {
  notify: (notification: Notification) => void;
  call: (call: ToolCall) => Promise<ToolCallResult>;
  fail: (error: Error) => void;
};

type Incoming = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message: string };
};

/** Requests Codex makes that need a person; bots never get them (they run with approvals off). */
const DECLINED: Record<string, unknown> = {
  "item/commandExecution/requestApproval": { decision: "decline" },
  "item/fileChange/requestApproval": { decision: "decline" },
  execCommandApproval: { decision: "denied" },
  applyPatchApproval: { decision: "denied" },
  "mcpServer/elicitation/request": {
    action: "decline",
    content: null,
    _meta: null,
  },
};

const isToolCall = (
  params: Record<string, unknown>
): params is Record<string, unknown> & ToolCall =>
  typeof params.threadId === "string" &&
  typeof params.callId === "string" &&
  typeof params.tool === "string";

export function startCodexServer(command: string, home: string) {
  const child = spawn(command, ["app-server"], {
    // Only what Codex needs, in the app's own home: OPENAI_BASE_URL or an API
    // key exported in a terminal would send the plan's turns somewhere else.
    env: runtimeEnv(process.env, { CODEX_HOME: home }),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const threads = new Map<string, ThreadListener>();
  const listeners = new Set<(notification: Notification) => void>();
  let nextId = 0;
  let exited: Error | null = null;
  const closed = Promise.withResolvers<Error>();
  let stderr = "";

  const write = (message: object) => {
    if (!exited) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  };

  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
    log.warn("codex", chunk.toString().trimEnd());
  });
  child.on("error", (error) => shutDown(error));
  child.on("exit", (code) =>
    shutDown(
      new Error(
        `Codex stopped (exit ${code ?? "?"}).${stderr ? ` ${stderr.trim().split("\n").at(-1)}` : ""}`
      )
    )
  );

  function shutDown(error: Error) {
    if (exited) {
      return;
    }
    log.warn("codex", error.message);
    exited = error;
    closed.resolve(error);
    for (const request of pending.values()) {
      request.reject(error);
    }
    pending.clear();
    for (const thread of threads.values()) {
      thread.fail(error);
    }
    threads.clear();
  }

  async function answer(
    id: number | string,
    method: string,
    params: Record<string, unknown>
  ) {
    const thread =
      typeof params.threadId === "string"
        ? threads.get(params.threadId)
        : undefined;
    if (method === "item/tool/call" && thread && isToolCall(params)) {
      write({ id, result: await thread.call(params) });
    } else if (method in DECLINED) {
      write({ id, result: DECLINED[method] });
    } else {
      write({
        id,
        error: { code: -32_601, message: `${method} isn't supported here.` },
      });
    }
  }

  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: Incoming;
    try {
      message = JSON.parse(line) as Incoming;
    } catch {
      return;
    }
    const { id, method, params = {} } = message;
    if (method && id !== undefined) {
      void answer(id, method, params);
    } else if (method) {
      const notification = { method, params };
      for (const listener of listeners) {
        listener(notification);
      }
      if (typeof params.threadId === "string") {
        threads.get(params.threadId)?.notify(notification);
      }
    } else if (typeof id === "number") {
      const request = pending.get(id);
      pending.delete(id);
      if (message.error) {
        request?.reject(new Error(message.error.message));
      } else {
        request?.resolve(message.result);
      }
    }
  });

  return {
    get exited() {
      return exited !== null;
    },

    /** Settles with why once the server has gone away; it never rejects. */
    closed: closed.promise,

    request<M extends keyof Methods>(
      method: M,
      params: Methods[M]["params"]
    ): Promise<Methods[M]["result"]> {
      if (exited) {
        return Promise.reject(exited);
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        // Results are typed by the protocol (see Methods); JSON is trusted at this boundary.
        pending.set(id, {
          resolve: (value) => resolve(value as Methods[M]["result"]),
          reject,
        });
        write({ id, method, params });
      });
    },

    notify(method: string) {
      write({ method });
    },

    /** Routes a thread's notifications and tool calls; returns how to stop. */
    attach(threadId: string, listener: ThreadListener) {
      threads.set(threadId, listener);
      return () => threads.delete(threadId);
    },

    listen(listener: (notification: Notification) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close() {
      child.kill();
    },
  };
}

export type CodexServer = ReturnType<typeof startCodexServer>;
