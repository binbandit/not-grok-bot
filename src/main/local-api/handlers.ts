import type { Runner, TurnEnd } from "@/agent/runner";
import { matchBot } from "@/local-api/match";
import type { LocalHandlers } from "@/local-api/server";
import { chatLines, replyFrom } from "@/local-api/transcript";
import { isTaskBot } from "@/projects";
import type { Services } from "@/services";
import type { BotInfo, Reply } from "@/shared/local-api";
import type { Bot, Item } from "@/shared/types";
import { directConversationId } from "@/store";

// What `ngb` and its MCP server can do: the same things the human does in a
// chat, as the human. Messages land in the bot's chat with a note saying where
// they came from, so nothing happens out of the human's sight.

/** How often a waiting `ask` looks for approvals the bot is stuck on. */
const WATCH_MS = 1000;
/** Enough to hold everything a long turn posts (each tool call can add a line). */
const TURN_ITEMS = 400;

/** What the human is asked for in the app, worded for someone waiting elsewhere. */
function needsYou(item: Item) {
  if (item.kind === "approval" && item.status === "pending") {
    const [detail = ""] = item.detail.trim().split("\n");
    return `wants to ${item.title}${detail ? `: ${detail}` : ""}`;
  }
  if (item.kind === "takeover" && item.status === "pending") {
    return `needs you on its computer: ${item.reason}`;
  }
  return null;
}

/**
 * Chats with an `ngb ask` waiting on the reply. Whoever asked is reading it,
 * so the reply doesn't mark the chat unread or notify (a busy agent asking
 * over MCP would otherwise ring all day). Approvals and questions still do.
 */
export function createAsked() {
  const waiting = new Map<string, number>();
  return {
    isAwaited: (item: Item) =>
      (item.kind === "bot" || item.kind === "file") &&
      (waiting.get(item.conversationId) ?? 0) > 0,
    /** Marks a chat as awaited until the returned function is called. */
    hold(conversationId: string) {
      waiting.set(conversationId, (waiting.get(conversationId) ?? 0) + 1);
      return () => {
        const left = (waiting.get(conversationId) ?? 1) - 1;
        if (left > 0) {
          waiting.set(conversationId, left);
        } else {
          waiting.delete(conversationId);
        }
      };
    },
  };
}
export type Asked = ReturnType<typeof createAsked>;

type Waited = { end: TurnEnd | undefined } | "timeout" | "hung-up";

/** Settles with the turn's end, unless the wait runs out or the caller leaves first. */
function within(
  turn: Promise<TurnEnd[]>,
  timeoutMs: number | undefined,
  signal: AbortSignal
): Promise<Waited> {
  const { promise, resolve } = Promise.withResolvers<Waited>();
  const timer = timeoutMs
    ? setTimeout(() => resolve("timeout"), timeoutMs)
    : undefined;
  const onHangUp = () => resolve("hung-up");
  signal.addEventListener("abort", onHangUp, { once: true });
  void turn.then(([end]) => resolve({ end }));
  return promise.finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", onHangUp);
  });
}

export function createLocalHandlers(
  services: Services,
  runner: Runner,
  asked: Asked
): LocalHandlers {
  const { store, chat } = services;

  const find = (query: string) => {
    const found = matchBot(query, store.bots.all(), store.projects.all());
    if ("error" in found) {
      throw new Error(found.error);
    }
    return found.bot;
  };

  const workingBots = () => new Set(Object.values(runner.working()).flat());

  const describe = (bot: Bot, working: ReadonlySet<string>): BotInfo => {
    const project = bot.projectId
      ? store.projects.get(bot.projectId)
      : undefined;
    return {
      id: bot.id,
      name: bot.name,
      role: bot.role,
      kind: isTaskBot(bot)
        ? "task"
        : project?.chiefBotId === bot.id
          ? "chief"
          : "bot",
      project: project?.name ?? null,
      working: working.has(bot.id),
    };
  };

  const names = () =>
    new Map(
      [...store.formerBots.all(), ...store.bots.all()].map((bot) => [
        bot.id,
        bot.name,
      ])
    );

  /** Posts the message in the bot's own chat, as the human. */
  const post = (bot: Bot, text: string, source: string) => {
    const conversationId = directConversationId(bot.id);
    chat.post({ kind: "user", conversationId, text, attachments: [], source });
    return conversationId;
  };

  /** Tells the caller, once each, about approvals and takeovers the bot is waiting on. */
  const watch = (
    bot: Bot,
    conversationId: string,
    since: number,
    progress: (text: string) => void
  ) => {
    const told = new Set<string>();
    return setInterval(() => {
      for (const item of store.items.recent(conversationId, 30)) {
        const ask = needsYou(item);
        if (
          ask &&
          item.createdAt >= since &&
          "botId" in item &&
          item.botId === bot.id &&
          !told.has(item.id)
        ) {
          told.add(item.id);
          progress(`${bot.name} ${ask}. Answer in Not Grok Bot.`);
        }
      }
    }, WATCH_MS);
  };

  return {
    bots: () => {
      const working = workingBots();
      const bots = store.bots.all();
      return {
        bots: bots.map((bot) => describe(bot, working)),
        projects: store.projects.all().map((project) => ({
          name: project.name,
          repoPath: project.repoPath,
          chief: store.bots.get(project.chiefBotId)?.name ?? "",
          taskBots: bots
            .filter((bot) => isTaskBot(bot) && bot.projectId === project.id)
            .map((bot) => bot.name),
        })),
      };
    },

    status: () => {
      const bots = new Map(store.bots.all().map((bot) => [bot.id, bot]));
      const busy = new Set<string>();
      const working = Object.entries(runner.working()).flatMap(
        ([conversationId, botIds]) =>
          botIds.flatMap((botId) => {
            const bot = bots.get(botId);
            if (!bot) {
              return [];
            }
            busy.add(botId);
            const conversation = store.conversations.get(conversationId);
            return [
              {
                bot: bot.name,
                where:
                  conversation?.kind === "group"
                    ? (conversation.name ?? "a group chat")
                    : null,
              },
            ];
          })
      );
      const waiting = store.items.unfinished().flatMap((item) => {
        const ask = needsYou(item);
        const bot = "botId" in item ? bots.get(item.botId ?? "") : undefined;
        return ask && bot ? [{ bot: bot.name, text: ask }] : [];
      });
      const idle = [...bots.values()]
        .filter((bot) => !busy.has(bot.id))
        .map((bot) => bot.name);
      return { working, waiting, idle };
    },

    tell: ({ bot: query, text, source }) => {
      const bot = find(query);
      runner.onUserMessage(post(bot, text, source), text);
      return { bot: bot.name };
    },

    ask: async ({ bot: query, text, source, timeoutMs }, call) => {
      const bot = find(query);
      if (workingBots().has(bot.id)) {
        call.progress(`${bot.name} is busy and will get to this next.`);
      }
      const conversationId = post(bot, text, source);
      const watching = watch(bot, conversationId, Date.now(), call.progress);
      const release = asked.hold(conversationId);
      try {
        const waited = await within(
          runner.awaitReplies(conversationId, text),
          timeoutMs,
          call.signal
        );
        const unanswered: Reply = {
          bot: bot.name,
          status: "timeout",
          text: "",
          files: [],
        };
        if (waited === "timeout" || waited === "hung-up") {
          return unanswered;
        }
        const { end } = waited;
        if (end?.status !== "done") {
          return { ...unanswered, status: "stopped" };
        }
        const posted = store.items
          .recent(conversationId, TURN_ITEMS)
          .filter(
            (item) =>
              item.createdAt >= end.startedAt &&
              "botId" in item &&
              item.botId === bot.id
          );
        return replyFrom(bot.name, end.reply, posted);
      } finally {
        clearInterval(watching);
        release();
      }
    },

    chat: ({ bot: query, limit }) => {
      const bot = find(query);
      const items = store.items.recent(directConversationId(bot.id), limit);
      return {
        bot: describe(bot, workingBots()),
        lines: chatLines(items, names(), store.settings().userName),
      };
    },
  };
}
