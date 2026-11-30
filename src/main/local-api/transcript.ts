import { redact } from "@/redact";
import type { ChatLine, ChatReaction, Reply } from "@/shared/local-api";
import type { Item } from "@/shared/types";

// Chat items worded for a terminal or another agent: who said what, with
// activity (approvals, takeovers, events) as short lines.

const LETTERS = "ABCDEFGHIJ";

/** Names of current and former bots, by id. */
type Names = ReadonlyMap<string, string>;

const options = (choices: readonly string[]) =>
  choices.map((option, i) => `${LETTERS[i]}) ${option}`).join("  ");

export function chatLines(
  items: readonly Item[],
  names: Names,
  userName: string
): ChatLine[] {
  const you = userName.trim() || "You";
  const who = (botId: string | null) =>
    (botId ? names.get(botId) : undefined) ?? "A bot";
  const reacted = (item: Item): { reactions?: ChatReaction[] } =>
    item.reactions?.length
      ? {
          reactions: item.reactions.map((reaction) => ({
            emoji: reaction.emoji,
            by: reaction.botId ? who(reaction.botId) : you,
          })),
        }
      : {};
  const lineFor = (item: Item): ChatLine[] => {
    const at = item.createdAt;
    switch (item.kind) {
      case "user": {
        const files = item.attachments.map((file) => `[File: ${file.path}]`);
        const text = [item.text.trim(), ...files].filter(Boolean).join("\n");
        return [
          {
            at,
            kind: "user",
            author: you,
            text,
            ...(item.source ? { source: item.source } : {}),
            ...reacted(item),
          },
        ];
      }
      case "bot":
        return item.text.trim()
          ? [
              {
                at,
                kind: "bot",
                author: who(item.botId),
                text: item.text.trim(),
                ...reacted(item),
              },
            ]
          : [];
      // A bot's reasoning is an aside in the app; the chat is what it said and did.
      case "thoughts":
        return [];
      case "file":
        return [
          {
            at,
            kind: "bot",
            author: who(item.botId),
            text: `[Sent ${item.file.path}]`,
            ...reacted(item),
          },
        ];
      case "choice": {
        const answer =
          item.answer === null
            ? ""
            : `\nAnswered ${LETTERS[item.answer]}: ${item.options[item.answer]}`;
        return [
          {
            at,
            kind: "bot",
            author: who(item.botId),
            text: `${item.question.trim()}\n${options(item.options)}${answer}`,
          },
        ];
      }
      case "event":
        return [{ at, kind: "activity", author: null, text: item.text }];
      case "approval":
        return [
          {
            at,
            kind: "activity",
            author: who(item.botId),
            text: `asked to ${item.title}: ${redact(item.detail).split("\n")[0] ?? ""} (${item.status === "pending" ? "waiting for you" : item.status})`,
          },
        ];
      case "takeover":
        return [
          {
            at,
            kind: "activity",
            author: who(item.botId),
            text: `asked you to take over its computer: ${item.reason} (${item.status === "pending" ? "waiting for you" : item.status})`,
          },
        ];
      case "error":
        return [{ at, kind: "error", author: null, text: item.text }];
    }
  };
  return items.flatMap(lineFor);
}

/**
 * What a bot posted during one turn, gathered into the answer for `ngb ask`,
 * with the emoji it put on the message, if it reacted.
 */
export function replyFrom(
  bot: string,
  reply: string,
  posted: readonly Item[],
  reaction?: string
): Reply {
  const files = posted.flatMap((item) =>
    item.kind === "file" ? [item.file.path] : []
  );
  const reacted = reaction ? { reaction } : {};
  const question = posted.findLast((item) => item.kind === "choice");
  const error = posted.findLast((item) => item.kind === "error");
  if (error) {
    return {
      bot,
      status: "failed",
      text: reply,
      files,
      error: error.text,
      ...reacted,
    };
  }
  if (question?.kind === "choice" && question.answer === null) {
    return {
      bot,
      status: "asked",
      text: reply,
      files,
      question: { text: question.question, options: question.options },
      ...reacted,
    };
  }
  return { bot, status: "replied", text: reply, files, ...reacted };
}
