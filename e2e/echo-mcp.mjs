// A minimal MCP server over stdio with one tool, `echo`, for the connector test.
// With --slow it takes a moment to list its tools, like a server that's
// slow to start, so a turn can be stopped while it's still getting ready.
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const LIST_DELAY_MS = process.argv.includes("--slow") ? 1500 : 0;

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

const handlers = {
  initialize: (params) => ({
    protocolVersion: params?.protocolVersion ?? "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "echo", version: "1.0.0" },
  }),
  "tools/list": () => ({
    tools: [
      {
        name: "echo",
        description: "Repeats the text back.",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
    ],
  }),
  "tools/call": (params) => ({
    content: [{ type: "text", text: `echo: ${params?.arguments?.text ?? ""}` }],
  }),
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) {
    return; // A notification, e.g. notifications/initialized.
  }
  if (message.method === "tools/list") {
    await sleep(LIST_DELAY_MS);
  }
  const handler = handlers[message.method];
  send(
    handler
      ? { id: message.id, result: handler(message.params) }
      : {
          id: message.id,
          error: { code: -32_601, message: `Unknown method ${message.method}` },
        }
  );
});
