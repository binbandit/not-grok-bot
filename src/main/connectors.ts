import type { MCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";
import type { ConnectorDraft } from "@/shared/api";
import type { Bot, Connector } from "@/shared/types";
import type { Store } from "@/store";

// Connectors are MCP servers: remote (HTTP) or local (a command speaking stdio).
// Clients are created on first use and reused until the connector changes.

type Live = { client: MCPClient; tools: ToolSet; config: string };

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_|_$/gu, "")
    .slice(0, 24) || "connector";

/** Connects to an MCP server. The client loads with the first connector a bot uses, not with the app. */
async function connect(connector: ConnectorDraft): Promise<MCPClient> {
  const { createMCPClient } = await import("@ai-sdk/mcp");
  if (connector.kind === "http") {
    return createMCPClient({
      transport: {
        type: "http",
        url: connector.url,
        headers: connector.headers,
        redirect: "error",
      },
    });
  }
  const { StdioMCPTransport } = await import("@ai-sdk/mcp/mcp-stdio");
  return createMCPClient({
    transport: new StdioMCPTransport({
      command: connector.command,
      args: connector.args,
      env: { ...(process.env as Record<string, string>), ...connector.env },
    }),
  });
}

/** Model APIs only accept letters, digits, _ and - in tool names (up to 64 characters). */
const UNSAFE_TOOL_CHARS = /[^a-zA-Z0-9_-]/gu;
const toolName = (connector: string, tool: string) =>
  `${slug(connector)}__${tool.replace(UNSAFE_TOOL_CHARS, "_")}`.slice(0, 64);

export function createConnectors(store: Store) {
  // One connection per connector, shared by every bot. The promise is cached so
  // two bots starting at once share one connection rather than each opening one.
  const live = new Map<string, { config: string; ready: Promise<Live> }>();

  async function open(connector: Connector): Promise<Live> {
    const client = await connect(connector);
    try {
      return {
        client,
        tools: await client.tools(),
        config: JSON.stringify(connector),
      };
    } catch (error) {
      // A server that starts but can't list its tools must not be left running.
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  function load(connector: Connector): Promise<ToolSet> {
    const config = JSON.stringify(connector);
    const existing = live.get(connector.id);
    if (existing?.config === config) {
      return existing.ready.then((connection) => connection.tools);
    }
    void existing?.ready
      .then((connection) => connection.client.close())
      .catch(() => undefined);
    const ready = open(connector);
    live.set(connector.id, { config, ready });
    // A failed connection is forgotten so the next turn tries again.
    ready.catch(() => {
      if (live.get(connector.id)?.ready === ready) {
        live.delete(connector.id);
      }
    });
    return ready.then((connection) => connection.tools);
  }

  return {
    /** Every tool from the bot's connectors, named `<connector>__<tool>`. Broken connectors are skipped. */
    async toolsFor(
      bot: Bot
    ): Promise<{ tools: ToolSet; names: string[]; failures: string[] }> {
      const connectors = bot.connectorIds.flatMap(
        (id) => store.connectors.get(id) ?? []
      );
      // Connect to every server at once; one slow or broken server shouldn't hold up the rest.
      const loaded = await Promise.allSettled(connectors.map(load));
      const tools: ToolSet = {};
      const names: string[] = [];
      const failures: string[] = [];
      loaded.forEach((result, i) => {
        const connector = connectors[i];
        if (!connector) {
          return;
        }
        if (result.status === "rejected") {
          const reason =
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason);
          failures.push(`${connector.name}: ${reason}`);
          return;
        }
        for (const [name, definition] of Object.entries(result.value)) {
          tools[toolName(connector.name, name)] = definition;
        }
        names.push(connector.name);
      });
      return { tools, names, failures };
    },

    async test(draft: ConnectorDraft) {
      const client = await connect(draft);
      try {
        return Object.keys(await client.tools());
      } finally {
        await client.close().catch(() => undefined);
      }
    },

    async forget(id: string) {
      const connection = live.get(id);
      live.delete(id);
      await connection?.ready
        .then((ready) => ready.client.close())
        .catch(() => undefined);
    },

    async closeAll() {
      const connections = [...live.values()];
      live.clear();
      await Promise.all(
        connections.map(({ ready }) =>
          ready
            .then((connection) => connection.client.close())
            .catch(() => undefined)
        )
      );
    },
  };
}

export type Connectors = ReturnType<typeof createConnectors>;
