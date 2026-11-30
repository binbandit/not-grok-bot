import { redact } from "@/redact";
import { plainText } from "@/shared/plain-text";
import type { ApprovalStatus, Conversation, Item } from "@/shared/types";

// Turns a chat into a Markdown document: a title, the dates it spans, then each
// message under its day with who said it and when. Activity (events, approvals,
// errors) reads as short italic lines, the way the chat shows it.

export type ChatExport = {
  conversation: Conversation;
  /** Oldest first. */
  items: Item[];
  /** Names of current and former bots, by id. */
  names: ReadonlyMap<string, string>;
  userName: string;
};

/** Defaults to this Mac's locale and time zone; tests pin both. */
type Clock = { locale?: string; timeZone?: string };

const LETTERS = "ABCDEFGHIJ";
const QUOTE_CHARS = 120;
const WHITESPACE_RUN = /\s+/gu;
const BACKTICK_RUN = /`+/gu;
/** Markdown that would end an italic line early or turn into a link or tag. */
const INLINE_SPECIAL = /[\\`*_[\]<>]/gu;
/** Newer ICU puts thin and narrow no-break spaces in dates; plain spaces read the same everywhere. */
const ODD_SPACES = /[  ]/gu;
const UNSAFE_FILENAME = /[/\\:*?"<>|]+/gu;

const APPROVAL_STATUS: Record<ApprovalStatus, string> = {
  pending: "waiting",
  allowed: "allowed",
  denied: "denied",
  expired: "expired",
};
const TAKEOVER_STATUS = {
  pending: "waiting",
  done: "handed back",
  expired: "expired",
} as const;

const flat = (text: string) => text.replace(WHITESPACE_RUN, " ").trim();
const escapeInline = (text: string) => text.replace(INLINE_SPECIAL, "\\$&");
const italic = (text: string) => `*${escapeInline(flat(text))}*`;

/** Inline code that survives backticks inside it. */
function code(text: string) {
  const longest = Math.max(
    0,
    ...Array.from(text.matchAll(BACKTICK_RUN), ([run]) => run.length)
  );
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function dates(clock: Clock) {
  const formatter = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(clock.locale, {
      ...options,
      timeZone: clock.timeZone,
    });
  const day = formatter({ dateStyle: "full" });
  const time = formatter({ timeStyle: "short" });
  const span = formatter({ dateStyle: "medium" });
  const clean = (text: string) => text.replace(ODD_SPACES, " ");
  return {
    day: (at: number) => clean(day.format(at)),
    time: (at: number) => clean(time.format(at)),
    /** "Nov 20 – 26, 2026", or one date when it all happened that day. */
    span: (from: number, to: number) => clean(span.formatRange(from, to)),
  };
}

const list = (names: string[], clock: Clock) =>
  new Intl.ListFormat(clock.locale, { type: "conjunction" }).format(names);

export function chatTitle(chat: ChatExport, clock: Clock = {}) {
  const { conversation } = chat;
  const members = conversation.botIds.map(
    (id) => chat.names.get(id) ?? "A bot"
  );
  if (conversation.kind === "group") {
    return conversation.name ?? list(members, clock);
  }
  return `Chat with ${members[0] ?? "a bot"}`;
}

/** A save-dialog name like "Chat with Ada.md". */
export const exportFileName = (title: string) =>
  `${title.replace(UNSAFE_FILENAME, "-").trim() || "Chat"}.md`;

export function chatMarkdown(chat: ChatExport, clock: Clock = {}): string {
  const { day, time, span } = dates(clock);
  const you = chat.userName.trim() || "You";
  const who = (botId: string | null | undefined) =>
    (botId ? chat.names.get(botId) : undefined) ?? "A bot";
  const byId = new Map(chat.items.map((item) => [item.id, item]));

  const message = (author: string, at: number, ...body: string[]) =>
    [`**${author}** · ${time(at)}`, ...body.filter(Boolean)].join("\n\n");

  /** "*Reactions: ❤️ You, 👍 Ada*" under a message people reacted to. */
  const reactions = (item: Item) =>
    item.reactions?.length
      ? italic(
          `Reactions: ${item.reactions
            .map(
              (reaction) =>
                `${reaction.emoji} ${reaction.botId ? who(reaction.botId) : you}`
            )
            .join(", ")}`
        )
      : "";

  /** "> Ada: the start of what you replied to" */
  const quote = (id: string | undefined) => {
    const quoted = id ? byId.get(id) : undefined;
    if (!(quoted?.kind === "user" || quoted?.kind === "bot")) {
      return "";
    }
    const text = plainText(quoted.text);
    const short =
      text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS)}…` : text;
    return `> ${quoted.kind === "user" ? you : who(quoted.botId)}: ${short}`;
  };

  const render = (item: Item): string => {
    switch (item.kind) {
      case "user":
        return message(
          you,
          item.createdAt,
          quote(item.replyTo),
          item.text.trim(),
          ...item.attachments.map((file) => `File: ${code(file.path)}`),
          reactions(item)
        );
      case "bot":
        return item.text.trim()
          ? message(
              who(item.botId),
              item.createdAt,
              item.text.trim(),
              reactions(item)
            )
          : "";
      // An export is the conversation itself; thoughts were only ever an aside.
      case "thoughts":
        return "";
      case "file":
        return message(
          who(item.botId),
          item.createdAt,
          `File: ${code(item.file.path)}`,
          reactions(item)
        );
      case "choice":
        return message(
          who(item.botId),
          item.createdAt,
          item.question.trim(),
          item.options
            .map(
              (option, i) =>
                `- [${item.answer === i ? "x" : " "}] ${LETTERS[i]}: ${option}`
            )
            .join("\n")
        );
      case "event":
        return italic(item.text);
      case "approval": {
        const [detail = ""] = redact(item.detail).trim().split("\n");
        return `*${escapeInline(`${who(item.botId)} asked to ${flat(item.title)}`)}${detail ? `: ${code(detail)}` : ""} (${APPROVAL_STATUS[item.status]})*`;
      }
      case "takeover":
        return italic(
          `${who(item.botId)} asked you to take over its computer: ${item.reason} (${TAKEOVER_STATUS[item.status]})`
        );
      case "error":
        return italic(`Error: ${item.text}`);
    }
  };

  const [first] = chat.items;
  const last = chat.items.at(-1);
  const when =
    first && last ? span(first.createdAt, last.createdAt) : "No messages yet";
  const subtitle =
    chat.conversation.kind === "group"
      ? `Group chat with ${list(chat.conversation.botIds.map(who), clock)} · ${when}`
      : when;

  const blocks = [`# ${chatTitle(chat, clock)}`, subtitle];
  let currentDay = "";
  for (const item of chat.items) {
    const block = render(item);
    if (!block) {
      continue;
    }
    const heading = day(item.createdAt);
    if (heading !== currentDay) {
      blocks.push(`## ${heading}`);
      currentDay = heading;
    }
    blocks.push(block);
  }
  return `${blocks.join("\n\n")}\n`;
}
