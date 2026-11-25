// A minimal MCP server over stdio with one tool, `echo`, for the connector test.
import { createInterface } from "node:readline";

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

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) {
    return; // A notification, e.g. notifications/initialized.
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
