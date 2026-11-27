import type { ModelMessage } from "ai";
import { redact } from "@/redact";
import type { Bot, Item } from "@/shared/types";

// Bots see a conversation as a transcript built from the chat items, not as raw
// tool-call logs. That keeps history compact, works with any provider, and lets
// every bot in a group read the same conversation from its own point of view.

const LETTERS = "ABCDEFGHIJ";
const KEEP_PAGE_RESULTS = 2;

type Line = Omit<HistoryLine, "id">;

function describe(
  item: Item,
  self: Bot,
  bots: ReadonlyMap<string, Bot>,
  userName: string,
  group: boolean
): Line | null {
  const nameOf = (botId: string | null) =>
    (botId && bots.get(botId)?.name) || "A teammate";
  const mine = "botId" in item && item.botId === self.id;
  switch (item.kind) {
    case "user": {
      const reply = item.replyTo ? "(replying to an earlier message) " : "";
      const files =
        item.attachments.length > 0
          ? `\n(Attached: ${item.attachments.map((file) => file.path).join(", ")})`
          : "";
      // Agents use the local API too, so the bot knows who's really asking.
      const source = item.source ? `[Sent from ${item.source}] ` : "";
      return {
        role: "user",
        text: `${group ? `${userName}: ` : ""}${source}${reply}${item.text}${files}`,
      };
    }
    case "bot":
      return mine
        ? { role: "assistant", text: item.text }
        : { role: "user", text: `${nameOf(item.botId)}: ${item.text}` };
    case "event": {
      const text = item.detail ? `${item.text}: ${item.detail}` : item.text;
      return mine
        ? { role: "assistant", text: `[${text}]` }
        : {
            role: "user",
            text: `[${item.botId ? `${nameOf(item.botId)}: ` : ""}${text}]`,
          };
    }
    case "file":
      return mine
        ? { role: "assistant", text: `[Sent file ${item.file.path}]` }
        : {
            role: "user",
            text: `[${nameOf(item.botId)} sent file ${item.file.path}]`,
          };
    case "choice": {
      if (!mine) {
        return null;
      }
      const options = item.options
        .map((option, i) => `${LETTERS[i]}) ${option}`)
        .join(" ");
      return {
        role: "assistant",
        text: `[Asked: ${item.question} (options: ${options})]`,
      };
    }
    case "approval":
      return mine
        ? {
            role: "assistant",
            text: `[Asked for approval to ${item.title}: ${redact(item.detail)} → ${item.status}]`,
          }
        : null;
    case "takeover":
      return mine
        ? {
            role: "assistant",
            text: `[Asked the human to take over the computer: ${item.reason} → ${item.status}]`,
          }
        : null;
    // Thoughts are for the human. The model reasons afresh each turn, and its
    // replies already say what it concluded.
    case "thoughts":
    case "error":
      return null;
  }
}

/**
 * One chat item as a bot reads it, keyed by the item. Each renders on its own,
 * the same way every turn, so a turn's prompt can start with the last one's.
 */
export type HistoryLine = {
  id: string;
  role: "user" | "assistant";
  text: string;
};

export function historyLines(
  items: readonly Item[],
  self: Bot,
  bots: ReadonlyMap<string, Bot>,
  options: { userName: string; group: boolean }
): HistoryLine[] {
  const userName = options.userName || "The human";
  return items
    .filter((item) => !(item.kind === "bot" && item.streaming))
    .flatMap((item) => {
      const line = describe(item, self, bots, userName, options.group);
      return line && line.text.trim() !== "" ? [{ id: item.id, ...line }] : [];
    });
}

/**
 * The lines as chat messages, with this turn's note (why it started, and
 * what's true right now) closing the last user turn. Providers want turns
 * that alternate, so consecutive lines from one side merge.
 */
export function asMessages(
  lines: readonly HistoryLine[],
  note: string
): ModelMessage[] {
  const messages: { role: Line["role"]; content: string }[] = [];
  const all: Line[] = [...lines, { role: "user", text: note }];
  for (const { role, text } of all) {
    const previous = messages.at(-1);
    if (previous?.role === role) {
      previous.content += `\n\n${text}`;
    } else {
      messages.push({ role, content: text });
    }
  }
  if (messages[0]?.role === "assistant") {
    messages.unshift({
      role: "user",
      content: "(Earlier in this conversation)",
    });
  }
  return messages;
}

/**
 * Browser tools return whole page snapshots. Only the latest couple matter, so
 * older ones are swapped for a stub before each step to keep long runs affordable.
 */
export function compactOldPages(
  messages: ModelMessage[]
): ModelMessage[] | undefined {
  const pages: string[] = [];
  messages.forEach((message, i) => {
    if (message.role === "tool") {
      message.content.forEach((part, j) => {
        if (
          part.type === "tool-result" &&
          part.toolName.startsWith("browser_")
        ) {
          pages.push(`${i}:${j}`);
        }
      });
    }
  });
  if (pages.length <= KEEP_PAGE_RESULTS) {
    return;
  }
  const stale = new Set(pages.slice(0, -KEEP_PAGE_RESULTS));
  return messages.map((message, i) =>
    message.role === "tool"
      ? {
          ...message,
          content: message.content.map((part, j) =>
            part.type === "tool-result" && stale.has(`${i}:${j}`)
              ? {
                  ...part,
                  output: {
                    type: "text" as const,
                    value:
                      "[Older page snapshot removed. Take a new snapshot if you need it.]",
                  },
                }
              : part
          ),
        }
      : message
  );
}
