import type { MCPClient } from "@ai-sdk/mcp";
import { createMCPClient } from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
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

function connect(connector: ConnectorDraft): Promise<MCPClient> {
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
  return createMCPClient({
    transport: new StdioMCPTransport({
      command: connector.command,
      args: connector.args,
      env: { ...(process.env as Record<string, string>), ...connector.env },
    }),
  });
}

export function createConnectors(store: Store) {
  const live = new Map<string, Live>();

  async function load(connector: Connector): Promise<ToolSet> {
    const config = JSON.stringify(connector);
    const existing = live.get(connector.id);
    if (existing?.config === config) {
      return existing.tools;
    }
    await existing?.client.close().catch(() => undefined);
    const client = await connect(connector);
    const tools = await client.tools();
    live.set(connector.id, { client, tools, config });
    return tools;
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
          tools[`${slug(connector.name)}__${name}`.slice(0, 64)] = definition;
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
      await live
        .get(id)
        ?.client.close()
        .catch(() => undefined);
      live.delete(id);
    },

    async closeAll() {
      await Promise.all(
        [...live.values()].map(({ client }) =>
          client.close().catch(() => undefined)
        )
      );
      live.clear();
    },
  };
}

export type Connectors = ReturnType<typeof createConnectors>;
