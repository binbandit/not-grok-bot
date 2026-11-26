import type { Chat } from "@/chat";
import type { ThoughtsItem } from "@/shared/types";

/** Streaming thoughts reach the window at most this often, like bubbles. */
const STREAM_FLUSH_MS = 50;

/** The part of the chat that thoughts go to. */
type ThoughtsChat = {
  post: (item: Omit<ThoughtsItem, "id" | "createdAt">) => ThoughtsItem;
  update: Chat["update"];
};

/**
 * A bot's reasoning, gathered into one thoughts item per reply. Every stretch
 * of reasoning until the bot starts its next bubble (across tool calls) lands in
 * the same item, so a run of tool steps stays one line in the chat. The item is
 * posted on the first words, so silent reasoning leaves no empty line, but its
 * time still counts.
 */
export function createThoughts(
  chat: ThoughtsChat,
  conversationId: string,
  botId: string,
  now: () => number = Date.now
) {
  let current: ThoughtsItem | null = null;
  /** Thinking time toward the next reply from stretches that have ended. */
  let thoughtMs = 0;
  /** When the stretch under way began; null between stretches. */
  let since: number | null = null;
  let flushedAt = 0;

  const elapsed = () => thoughtMs + (since === null ? 0 : now() - since);

  function start() {
    since ??= now();
  }

  /** Ends the stretch under way. The item stays open for more, after the bot's tool calls. */
  function end() {
    if (since === null) {
      return;
    }
    thoughtMs += now() - since;
    since = null;
    if (current) {
      current.text = current.text.trim();
      current.durationMs = thoughtMs;
      current.streaming = false;
      chat.update(current);
    }
  }

  return {
    start,
    append(text: string) {
      start();
      if (!current) {
        if (!text.trim()) {
          return;
        }
        current = chat.post({
          kind: "thoughts",
          conversationId,
          botId,
          text: "",
          durationMs: 0,
          streaming: true,
        });
      } else if (!current.streaming) {
        if (!text.trim()) {
          return;
        }
        // A new stretch after the bot's tool calls reads as a new paragraph.
        current.streaming = true;
        current.text += "\n\n";
      }
      current.text += text;
      current.durationMs = elapsed();
      if (now() - flushedAt > STREAM_FLUSH_MS) {
        flushedAt = now();
        chat.update(current, { quiet: true });
      }
    },
    end,
    /** The bot started its reply (or the turn is over): later thoughts get a line of their own. */
    finish() {
      end();
      current = null;
      thoughtMs = 0;
    },
  };
}
