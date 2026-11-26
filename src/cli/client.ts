import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  Method,
  Params,
  Request,
  Response,
  Result,
} from "@/shared/local-api";
import { SOCKET_NAME } from "@/shared/local-api";

// Talks to the running app over its socket. One connection per call, so a
// long-lived caller (the MCP server) keeps working across app restarts.

export const NOT_RUNNING =
  "Not Grok Bot isn't running. Open it, then try again.";

/** The app's data folder: NGB_DATA_DIR when set (as the app reads it), else its standard place. */
export function socketPath(env: Readonly<Record<string, string | undefined>>) {
  const dataDir =
    env.NGB_DATA_DIR ||
    join(homedir(), "Library", "Application Support", "Not Grok Bot");
  return join(dataDir, SOCKET_NAME);
}

type Options = {
  onProgress?: (text: string) => void;
  /** Hangs up: the app stops waiting on the bot (which carries on in its chat). */
  signal?: AbortSignal;
};

export function call<M extends Method>(
  path: string,
  method: M,
  params: Params<M>,
  { onProgress, signal }: Options = {}
): Promise<Result<M>> {
  const { promise, resolve, reject } = Promise.withResolvers<Result<M>>();
  const socket = createConnection(path);
  let buffer = "";
  let settled = false;
  const settle = (outcome: () => void) => {
    if (!settled) {
      settled = true;
      outcome();
      socket.end();
    }
  };
  signal?.addEventListener(
    "abort",
    () => settle(() => reject(new Error("Stopped waiting."))),
    { once: true }
  );

  socket.setEncoding("utf8");
  socket.on("connect", () => {
    const request: Request = { id: 1, method, params };
    socket.write(`${JSON.stringify(request)}\n`);
  });
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (
      let newline = buffer.indexOf("\n");
      newline >= 0 && !settled;
      newline = buffer.indexOf("\n")
    ) {
      const response = JSON.parse(buffer.slice(0, newline)) as Response;
      buffer = buffer.slice(newline + 1);
      if ("progress" in response) {
        onProgress?.(response.progress);
      } else if ("error" in response) {
        settle(() => reject(new Error(response.error)));
      } else {
        // The app answers each method with that method's result.
        settle(() => resolve(response.result as Result<M>));
      }
    }
  });
  socket.on("error", (error: NodeJS.ErrnoException) => {
    // No socket file, or one nothing listens on (the app crashed or quit).
    const gone = error.code === "ENOENT" || error.code === "ECONNREFUSED";
    settle(() => reject(gone ? new Error(NOT_RUNNING) : error));
  });
  socket.on("close", () =>
    settle(() => reject(new Error("Not Grok Bot quit before it answered.")))
  );
  return promise;
}
