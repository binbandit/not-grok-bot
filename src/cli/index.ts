import { fstatSync } from "node:fs";
import type { Command } from "@/args";
import { parseArgs, sourceOf } from "@/args";
import { call, socketPath } from "@/client";
import type { Style } from "@/format";
import {
  formatBots,
  formatChat,
  formatReply,
  formatStatus,
  HELP,
  PLAIN,
} from "@/format";
import { serveMcp } from "@/mcp";
import type { StdinKind } from "@/message";
import { composeMessage, readsStdin } from "@/message";

// `ngb`: the bots from a terminal, script or CI job. It runs on the app's own
// Electron as Node (see the `ngb` launcher next to the built file), and talks
// to the running app over its socket.

/** Set when the CLI is built (scripts/build-cli.ts). */
const VERSION = process.env.NGB_VERSION ?? "dev";
/** More than a model could use; the message keeps the end of it. */
const MAX_STDIN_BYTES = 20 * 1024 * 1024;
/** `timeout(1)` exits with this when time runs out, so scripts can tell. */
const TIMED_OUT = 124;

const color =
  process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb";
const STYLE: Style = color
  ? {
      dim: (text) => (text ? `\u001b[2m${text}\u001b[22m` : text),
      bold: (text) => (text ? `\u001b[1m${text}\u001b[22m` : text),
    }
  : PLAIN;

const print = (text: string) => process.stdout.write(`${text}\n`);
const json = (value: unknown) => print(JSON.stringify(value, null, 2));
/** JSON for scripts that asked for it, otherwise the worded version. */
const show = <T>(asJson: boolean, value: T, worded: (value: T) => string) =>
  asJson ? json(value) : print(worded(value));

function stdinKind(): StdinKind {
  try {
    const stat = fstatSync(0);
    if (stat.isFIFO()) {
      return "pipe";
    }
    if (stat.isFile()) {
      return "file";
    }
    if (stat.isSocket()) {
      return "socket";
    }
    return process.stdin.isTTY ? "terminal" : "other";
  } catch {
    return "other";
  }
}

async function readStdin() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = chunk as Buffer;
    chunks.push(buffer);
    size += buffer.length;
    // Keep the newest output: drop old chunks once there's more than enough.
    while (size > MAX_STDIN_BYTES && chunks.length > 1) {
      size -= chunks.shift()?.length ?? 0;
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function messageFor(words: string[]) {
  const piped = readsStdin(stdinKind(), words.length > 0)
    ? await readStdin()
    : null;
  return composeMessage(words, piped);
}

/** "Waiting…" on a terminal's stderr while a bot works, with any notes above it. */
function waitingLine() {
  if (!process.stderr.isTTY) {
    return {
      note: (text: string) => process.stderr.write(`${text}\n`),
      done: () => undefined,
    };
  }
  const line = STYLE.dim("Waiting for a reply…");
  const clear = "\r\u001b[2K";
  process.stderr.write(line);
  return {
    note: (text: string) => process.stderr.write(`${clear}${text}\n${line}`),
    done: () => process.stderr.write(clear),
  };
}

async function run(command: Command): Promise<number> {
  const socket = socketPath(process.env);
  switch (command.command) {
    case "help":
      print(HELP);
      return 0;
    case "version":
      print(VERSION);
      return 0;
    case "mcp":
      await serveMcp(socket, VERSION);
      return 0;
    case "bots": {
      show(command.json, await call(socket, "bots", {}), (result) =>
        formatBots(result, STYLE)
      );
      return 0;
    }
    case "status": {
      show(command.json, await call(socket, "status", {}), (result) =>
        formatStatus(result, STYLE)
      );
      return 0;
    }
    case "chat": {
      const chat = await call(socket, "chat", {
        bot: command.bot,
        limit: command.limit,
      });
      show(command.json, chat, (result) => formatChat(result, STYLE));
      return 0;
    }
    case "tell": {
      const text = await messageFor(command.words);
      if (!text) {
        throw new UsageError(
          `Say what to send: ngb tell ${quote(command.bot)} "message", or pipe it in.`
        );
      }
      const sent = await call(socket, "tell", {
        bot: command.bot,
        text,
        source: sourceOf(command.from, process.env),
      });
      show(command.json, sent, ({ bot }) => `Sent to ${bot}.`);
      return 0;
    }
    case "ask": {
      const text = await messageFor(command.words);
      if (!text) {
        throw new UsageError(
          `Say what to ask: ngb ask ${quote(command.bot)} "question", or pipe it in.`
        );
      }
      const waiting = command.json ? null : waitingLine();
      const reply = await call(
        socket,
        "ask",
        {
          bot: command.bot,
          text,
          source: sourceOf(command.from, process.env),
          ...(command.timeoutMs ? { timeoutMs: command.timeoutMs } : {}),
        },
        { onProgress: (note) => waiting?.note(STYLE.dim(note)) }
      ).finally(() => waiting?.done());
      if (command.json) {
        json(reply);
      } else {
        const { ok, text: body } = formatReply(reply, {
          chat: `ngb chat ${quote(reply.bot)}`,
          answer: `ngb tell ${quote(reply.bot)} "B"`,
        });
        (ok ? process.stdout : process.stderr).write(`${body}\n`);
      }
      if (reply.status === "timeout") {
        return TIMED_OUT;
      }
      return reply.status === "replied" || reply.status === "asked" ? 0 : 1;
    }
  }
}

class UsageError extends Error {}

const SAFE_WORD = /^[\w.-]+$/u;
/** A bot's name as it would be typed in a shell. */
const quote = (name: string) => (SAFE_WORD.test(name) ? name : `"${name}"`);

const parsed = parseArgs(process.argv.slice(2));
if ("error" in parsed) {
  process.stderr.write(`ngb: ${parsed.error}\n`);
  process.exitCode = 2;
} else {
  try {
    process.exitCode = await run(parsed);
  } catch (error) {
    process.stderr.write(
      `ngb: ${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
