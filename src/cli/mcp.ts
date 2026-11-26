import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { call } from "@/client";
import { formatBots, formatChat, formatReply, PLAIN } from "@/format";

// `ngb mcp`: the team as an MCP server over stdio, so Claude Code, Codex and
// other agents can hand work to the bots. Messages arrive in the bot's chat
// marked as from that agent, like anything sent with ngb.

const INSTRUCTIONS = `These tools reach the human's Not Grok Bot team: AI teammates on this Mac, each with its own job, memory and computer. A project's chief owns a git repo and runs task bots that open pull requests.

Use list_bots to see who's on the team. ask_bot hands a bot a request and waits for its reply; tell_bot hands one off without waiting (good for work that takes a while, or many tasks at once). read_chat catches up on a bot's chat. Everything you send shows in the bot's chat, marked as from you, and the human sees it. Anything risky a bot does still waits for the human's approval in the app.`;

/** Default wait for ask_bot; an agent's own tool call times out eventually, and the bot keeps working regardless. */
const ASK_SECONDS = 600;

/** How an MCP client's own name reads under a message. */
const CLIENTS: Record<string, string> = {
  "claude-code": "Claude Code",
  "codex-mcp-client": "Codex",
  codex: "Codex",
};

const text = (body: string, isError = false) => ({
  content: [{ type: "text" as const, text: body }],
  ...(isError ? { isError } : {}),
});

const failure = (error: unknown) =>
  text(error instanceof Error ? error.message : String(error), true);

export async function serveMcp(socket: string, version: string) {
  const server = new McpServer(
    { name: "ngb", title: "Not Grok Bot", version },
    { instructions: INSTRUCTIONS }
  );
  const source = () => {
    const name = server.server.getClientVersion()?.name;
    return (name && (CLIENTS[name] ?? name)) || "an agent";
  };
  const bot = z
    .string()
    .describe(
      "The bot's name (any case), or a project's name to reach its chief."
    );

  server.registerTool(
    "list_bots",
    {
      title: "List bots",
      description:
        "Lists the team: each bot's name, job and whether it's working, and the projects (git repos) with their chiefs and task bots.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return text(formatBots(await call(socket, "bots", {}), PLAIN));
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "ask_bot",
    {
      title: "Ask a bot",
      description:
        "Sends a bot a message and waits for its reply to it. The bot does the work first (it may run commands, browse or delegate), so this can take minutes. If the wait runs out the bot keeps working, and read_chat shows its answer later.",
      inputSchema: {
        bot,
        message: z.string().min(1).describe("What to ask or hand over."),
        timeout_seconds: z
          .number()
          .int()
          .positive()
          .max(86_400)
          .optional()
          .describe(`How long to wait for the reply (default ${ASK_SECONDS}).`),
      },
    },
    async (args, extra) => {
      const progressToken = extra._meta?.progressToken;
      let progress = 0;
      try {
        const reply = await call(
          socket,
          "ask",
          {
            bot: args.bot,
            text: args.message,
            source: source(),
            timeoutMs: (args.timeout_seconds ?? ASK_SECONDS) * 1000,
          },
          {
            signal: extra.signal,
            // Approvals the bot is waiting on, for clients that show progress.
            onProgress: (note) => {
              if (progressToken !== undefined) {
                void extra.sendNotification({
                  method: "notifications/progress",
                  params: {
                    progressToken,
                    progress: ++progress,
                    message: note,
                  },
                });
              }
            },
          }
        );
        const { ok, text: body } = formatReply(reply, {
          chat: `read_chat with bot "${reply.bot}"`,
          answer: "reply with tell_bot",
        });
        return text(body, !ok && reply.status === "failed");
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "tell_bot",
    {
      title: "Tell a bot",
      description:
        "Sends a bot a message without waiting for a reply, for work that takes a while or a batch of tasks (a chief splits a list into task bots).",
      inputSchema: {
        bot,
        message: z.string().min(1).describe("What to hand over."),
      },
    },
    async (args) => {
      try {
        const sent = await call(socket, "tell", {
          bot: args.bot,
          text: args.message,
          source: source(),
        });
        return text(`Sent to ${sent.bot}.`);
      } catch (error) {
        return failure(error);
      }
    }
  );

  server.registerTool(
    "read_chat",
    {
      title: "Read a bot's chat",
      description:
        "Shows a bot's recent messages, oldest first: what it said, what it was sent, and its activity.",
      inputSchema: {
        bot,
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("How many recent messages (default 20)."),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const chat = await call(socket, "chat", {
          bot: args.bot,
          limit: args.limit,
        });
        return text(formatChat(chat, PLAIN));
      } catch (error) {
        return failure(error);
      }
    }
  );

  await server.connect(new StdioServerTransport());
}
