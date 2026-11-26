import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sleep } from "bun";
import type { LocalHandlers } from "@/local-api/server";
import { serveLocalApi } from "@/local-api/server";
import type { Response } from "@/shared/local-api";

const handlers: LocalHandlers = {
  bots: () => ({ bots: [], projects: [] }),
  status: () => ({ working: [], waiting: [], idle: [] }),
  tell: ({ bot }) => ({ bot }),
  ask: ({ bot, text }, call) => {
    call.progress(`${bot} wants to run a command`);
    return { bot, status: "replied", text: `Re: ${text}`, files: [] };
  },
  chat: ({ limit }) => {
    throw new Error(`no chat (limit ${limit})`);
  },
};

let dir = "";
let server: ReturnType<typeof serveLocalApi>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ngb-sock-"));
  server = serveLocalApi(join(dir, "ngb.sock"), handlers);
  // Wait for the listener to come up and lock the socket down.
  await sleep(30);
});
afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Sends raw lines and collects every response until `count` have arrived. */
function exchange(lines: string[], count: number): Promise<Response[]> {
  return new Promise((done, fail) => {
    const socket = createConnection(join(dir, "ngb.sock"));
    const responses: Response[] = [];
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("error", fail);
    socket.on("connect", () => socket.write(lines.join("")));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      responses.push(...parts.map((part) => JSON.parse(part) as Response));
      if (responses.length >= count) {
        socket.end();
        done(responses);
      }
    });
  });
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

test("only this user can reach the socket", () => {
  expect(statSync(join(dir, "ngb.sock")).mode.toString(8)).toEndWith("600");
});

test("answers each request by id, with progress first", async () => {
  const responses = await exchange(
    [
      line({
        id: 1,
        method: "ask",
        params: { bot: "QA", text: "hi", source: "the terminal" },
      }),
      line({
        id: 2,
        method: "tell",
        params: { bot: "QA", text: "go", source: "CI" },
      }),
    ],
    3
  );
  expect(responses).toContainEqual({
    id: 1,
    progress: "QA wants to run a command",
  });
  expect(responses).toContainEqual({
    id: 1,
    result: { bot: "QA", status: "replied", text: "Re: hi", files: [] },
  });
  expect(responses).toContainEqual({ id: 2, result: { bot: "QA" } });
});

test("bad requests get errors, not a dropped connection", async () => {
  const responses = await exchange(
    [
      "not json\n",
      line({ id: 3, method: "approve", params: {} }),
      line({
        id: 4,
        method: "tell",
        params: { bot: "QA", text: "   ", source: "CI" },
      }),
      line({ id: 5, method: "chat", params: { bot: "QA" } }),
    ],
    4
  );
  expect(responses[0]).toEqual({ id: 0, error: "That request isn't JSON." });
  expect(responses).toContainEqual({
    id: 3,
    error:
      'This version of Not Grok Bot doesn\'t know "approve". Update the app.',
  });
  expect(responses.find((response) => response.id === 4)).toMatchObject({
    error: expect.stringContaining("text"),
  });
  // Defaults are filled in before the handler runs.
  expect(responses).toContainEqual({ id: 5, error: "no chat (limit 20)" });
});

test("an envelope that isn't a request gets an error, and the socket keeps answering", async () => {
  const responses = await exchange(
    [
      "null\n",
      "[1, 2]\n",
      line({ id: "seven", method: "bots" }),
      line({ id: 6, method: 42 }),
      line({ id: 7, method: "bots" }),
    ],
    5
  );
  expect(responses.slice(0, 4)).toEqual(
    Array.from({ length: 4 }, () => ({
      id: 0,
      error: "That isn't an ngb request. Update ngb to match the app.",
    }))
  );
  expect(responses[4]).toEqual({ id: 7, result: { bots: [], projects: [] } });
});

test("a line over the limit is refused before it's read, however it arrives", async () => {
  // Valid JSON the app would otherwise answer, padded past the limit.
  const oversized = line({ id: 8, method: "bots", pad: "x".repeat(1_000_000) });
  const tooLong = [{ id: 0, error: "That request is too long." }];
  expect(await exchange([oversized], 1)).toEqual(tooLong);
  // Still arriving, with no end of line in sight.
  expect(await exchange([oversized.slice(0, -1)], 1)).toEqual(tooLong);
});
