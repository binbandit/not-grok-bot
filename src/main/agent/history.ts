import type { ModelMessage } from "ai";
import { redact } from "@/redact";
import type { Reactable } from "@/shared/reactions";
import { canReact, quoteOf } from "@/shared/reactions";
import type { Bot, Item, Reaction } from "@/shared/types";

// Bots see a conversation as a transcript built from the chat items, not as raw
// tool-call logs. That keeps history compact, works with any provider, and lets
// every bot in a group read the same conversation from its own point of view.

const LETTERS = "ABCDEFGHIJ";
const KEEP_PAGE_RESULTS = 2;
/**
 * An event's detail (a teammate's reply, a saved note, a command) in a later
 * turn. The bot read it in full when it happened; afterwards it rides along
 * in every turn's prompt for a long while, so only its start does.
 */
const DETAIL_LIMIT = 800;

const clipped = (text: string) =>
  text.length > DETAIL_LIMIT ? `${text.slice(0, DETAIL_LIMIT - 1)}…` : text;

/** Who wrote something, by id: the team, and bots that have since left it (retired task bots). */
export type Names = {
  get: (botId: string) => Pick<Bot, "name"> | undefined;
};

type Line = Omit<HistoryLine, "id">;

function describe(
  item: Item,
  self: Bot,
  bots: Names,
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
      // "Message from X" heads X's message, which is the next line anyway.
      if (item.icon === "message-in" && !item.detail) {
        return null;
      }
      const text = item.detail
        ? `${item.text}: ${clipped(item.detail)}`
        : item.text;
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
            text: `[Asked for approval to ${item.title}: ${clipped(redact(item.detail))} → ${item.status}]`,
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

/** A reaction's line: one per person per message. */
export const reactionLineId = (itemId: string, reaction: Reaction) =>
  `reaction:${itemId}:${reaction.botId ?? "human"}`;

/** "[Reacted 👍 to "thanks"]" for the bot's own, "[Sam reacted ❤️ to your message "…"]" for anyone else's. */
function describeReaction(
  item: Reactable,
  reaction: Reaction,
  self: Bot,
  bots: Names,
  userName: string
): Line {
  const quote = `"${quoteOf(item)}"`;
  if (reaction.botId === self.id) {
    return {
      role: "assistant",
      text: `[Reacted ${reaction.emoji} to ${quote}]`,
    };
  }
  const who = reaction.botId
    ? bots.get(reaction.botId)?.name || "A teammate"
    : userName;
  const yours =
    "botId" in item && item.botId === self.id ? "your message " : "";
  return {
    role: "user",
    text: `[${who} reacted ${reaction.emoji} to ${yours}${quote}]`,
  };
}

/**
 * The chat as a bot reads it. A reaction is a line of its own where it
 * happened, after everything older, rather than part of its message's line:
 * a message the bot was shown never changes, so a reaction adds on at the
 * end like any message and the prompt still starts the same way.
 */
export function historyLines(
  items: readonly Item[],
  self: Bot,
  bots: Names,
  options: { userName: string; group: boolean }
): HistoryLine[] {
  const userName = options.userName || "The human";
  const shown = items.filter(
    (item) => !(item.kind === "bot" && item.streaming)
  );
  const reactions = shown
    .flatMap((item) =>
      canReact(item)
        ? (item.reactions ?? []).map((reaction) => ({ item, reaction }))
        : []
    )
    .toSorted((a, b) => a.reaction.at - b.reaction.at);
  const lines: HistoryLine[] = [];
  let next = 0;
  /** Adds the reactions from before `at`. */
  const reactedBefore = (at: number) => {
    for (; next < reactions.length; next++) {
      const { item, reaction } = reactions[next] ?? {};
      if (!(item && reaction) || reaction.at >= at) {
        return;
      }
      lines.push({
        id: reactionLineId(item.id, reaction),
        ...describeReaction(item, reaction, self, bots, userName),
      });
    }
  };
  for (const item of shown) {
    reactedBefore(item.createdAt);
    const line = describe(item, self, bots, userName, options.group);
    if (line && line.text.trim() !== "") {
      lines.push({ id: item.id, ...line });
    }
  }
  reactedBefore(Number.POSITIVE_INFINITY);
  return lines;
}

/**
 * The ids of the lines `self` added to a chat since `since`: what it posted
 * and the reactions it left.
 */
export function producedSince(
  items: readonly Item[],
  self: Bot,
  bots: Names,
  options: { userName: string; group: boolean },
  since: number
): string[] {
  const mine = new Set(
    items.flatMap((item) => [
      ...("botId" in item && item.botId === self.id && item.createdAt >= since
        ? [item.id]
        : []),
      ...(item.reactions ?? [])
        .filter(
          (reaction) => reaction.botId === self.id && reaction.at >= since
        )
        .map((reaction) => reactionLineId(item.id, reaction)),
    ])
  );
  return historyLines(items, self, bots, options)
    .filter((line) => mine.has(line.id))
    .map((line) => line.id);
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
