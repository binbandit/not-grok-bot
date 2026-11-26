import { chmodSync, rmSync } from "node:fs";
import type { Socket } from "node:net";
import { createServer } from "node:net";
import { z } from "zod";
import { describeError } from "@/errors";
import { log } from "@/logs";
import type {
  Method,
  ParsedParams,
  Request,
  Response,
  Result,
} from "@/shared/local-api";
import { PARAMS, REQUEST } from "@/shared/local-api";

// The socket side of the local API (see shared/local-api.ts). Each line in is
// a request; each line out is progress on one, or its result.

/** A request line longer than this is a confused client, not a message. */
const MAX_LINE_CHARS = 1_000_000;

export type Call = {
  /** A short note for the person waiting, such as an approval the bot is waiting on. */
  progress: (text: string) => void;
  /** Aborts when the caller hangs up. */
  signal: AbortSignal;
};

export type LocalHandlers = {
  [M in Method]: (
    params: ParsedParams<M>,
    call: Call
  ) => Result<M> | Promise<Result<M>>;
};

const isMethod = (method: string): method is Method =>
  Object.hasOwn(PARAMS, method);

/** Sent with id 0 when a line has no id the caller could be waiting on. */
const NOT_JSON = "That request isn't JSON.";
const NOT_A_REQUEST = "That isn't an ngb request. Update ngb to match the app.";
const TOO_LONG = "That request is too long.";

/** The request on one line, or the error that answers it instead. */
function parseLine(line: string): { request: Request } | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { error: NOT_JSON };
  }
  const request = REQUEST.safeParse(value);
  return request.success ? { request: request.data } : { error: NOT_A_REQUEST };
}

function run<M extends Method>(
  handlers: LocalHandlers,
  method: M,
  params: unknown,
  call: Call
) {
  const parsed = PARAMS[method].safeParse(params ?? {});
  if (!parsed.success) {
    throw new Error(z.prettifyError(parsed.error));
  }
  // TypeScript can't follow a generic key from PARAMS to the matching handler.
  return handlers[method](parsed.data as ParsedParams<M>, call);
}

function serve(socket: Socket, handlers: LocalHandlers) {
  const hangUp = new AbortController();
  socket.on("close", () => hangUp.abort());
  // The caller went away mid-reply (Ctrl-C); the close handler covers it.
  socket.on("error", () => undefined);
  socket.setEncoding("utf8");

  const send = (response: Response) => {
    if (socket.writable) {
      socket.write(`${JSON.stringify(response)}\n`);
    }
  };

  const handle = async (line: string) => {
    const parsed = parseLine(line);
    if ("error" in parsed) {
      send({ id: 0, error: parsed.error });
      return;
    }
    const { id, method, params } = parsed.request;
    if (!isMethod(method)) {
      send({
        id,
        error: `This version of Not Grok Bot doesn't know "${method}". Update the app.`,
      });
      return;
    }
    try {
      const result = await run(handlers, method, params, {
        progress: (text) => send({ id, progress: text }),
        signal: hangUp.signal,
      });
      send({ id, result });
    } catch (error) {
      send({ id, error: describeError(error) });
    }
  };

  /** A line too long to be a message, whole or still arriving, ends the connection. */
  let refused = false;
  const refuse = () => {
    refused = true;
    send({ id: 0, error: TOO_LONG });
    socket.end(() => socket.destroy());
  };

  let buffer = "";
  socket.on("data", (chunk: string) => {
    if (refused) {
      return;
    }
    buffer += chunk;
    for (
      let newline = buffer.indexOf("\n");
      newline >= 0;
      newline = buffer.indexOf("\n")
    ) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.length > MAX_LINE_CHARS) {
        refuse();
        return;
      }
      if (line.trim()) {
        void handle(line);
      }
    }
    if (buffer.length > MAX_LINE_CHARS) {
      refuse();
    }
  });
}

/**
 * Listens on `path` until closed. Only this user may connect: the socket is
 * 0600, inside the user's own Library folder.
 */
export function serveLocalApi(path: string, handlers: LocalHandlers) {
  // A socket file outlives a crash, and nothing would answer on it.
  rmSync(path, { force: true });
  const server = createServer((socket) => serve(socket, handlers));
  server.on("error", (error) =>
    log.error("local-api", "The ngb socket stopped working", error)
  );
  server.listen(path, () => {
    chmodSync(path, 0o600);
    log.info("local-api", "Listening for ngb");
  });
  return {
    close() {
      server.close();
      rmSync(path, { force: true });
    },
  };
}
