import { ArrowUp, Plus, Sparkles, Square, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MarkGlyph } from "@/components/mark";
import { FileChip } from "@/components/messages";
import { replaceable, Slot } from "@/components/mod-ui";
import { cx } from "@/components/ui";
import { api } from "@/lib/bridge";
import { actions, useStore } from "@/lib/store";
import { modConversation } from "@/shared/mod-views";
import type { Conversation, FileRef, Mark } from "@/shared/types";

type Suggestion = {
  key: string;
  label: string;
  insert: string;
  hint?: string;
  mark?: Mark;
};

const TOKEN_AT_CARET =
  /(?<lead>^|\s)(?<trigger>[@/])(?<query>[^\s@/]*(?: [^\s@/]+){0,3})$/u;

/** Finds an `@name` or `/skill` token ending at the caret. */
function activeToken(text: string, caret: number) {
  const match = TOKEN_AT_CARET.exec(text.slice(0, caret));
  if (!match?.groups) {
    return null;
  }
  const { lead = "", trigger = "@", query = "" } = match.groups;
  return {
    trigger,
    query: query.toLowerCase(),
    start: match.index + lead.length,
  };
}

function BuiltInComposer({ conversation }: { conversation: Conversation }) {
  const bots = useStore((state) => state.bots);
  const skills = useStore((state) => state.skills);
  const replyTo = useStore((state) => state.replyTo);
  const working = useStore(
    (state) => (state.working[conversation.id]?.length ?? 0) > 0
  );
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<FileRef[]>([]);
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);

  const members = conversation.botIds.flatMap(
    (id) => bots.find((bot) => bot.id === id) ?? []
  );
  const placeholder =
    conversation.kind === "group"
      ? "Message the group"
      : `Ask ${members[0]?.name ?? "your bot"}`;

  useEffect(() => {
    if (replyTo) {
      input.current?.focus();
    }
  }, [replyTo]);

  // A starter picked under the bot's hello: the words land here, ready to edit and send.
  const prefill = useStore((state) =>
    state.prefill?.conversationId === conversation.id ? state.prefill : null
  );
  useEffect(() => {
    if (!prefill) {
      return;
    }
    setText(prefill.text);
    setCaret(prefill.text.length);
    useStore.setState({ prefill: null });
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(
        prefill.text.length,
        prefill.text.length
      );
    });
  }, [prefill]);

  const token = activeToken(text, caret);
  const suggestions = useMemo<Suggestion[]>(() => {
    if (!token) {
      return [];
    }
    if (token.trigger === "@") {
      // Group members first, then the rest of the team.
      const ordered = [
        ...members,
        ...bots.filter((bot) => !members.includes(bot)),
      ];
      return ordered
        .filter((bot) => bot.name.toLowerCase().includes(token.query))
        .map((bot) => ({
          key: bot.id,
          label: bot.name,
          insert: `@${bot.name} `,
          hint: bot.role,
          mark: bot.mark,
        }));
    }
    return skills
      .filter((skill) => skill.name.toLowerCase().includes(token.query))
      .map((skill) => ({
        key: skill.id,
        label: skill.name,
        insert: `/${skill.name} `,
        hint: skill.description,
      }));
  }, [token, members, bots, skills]);

  const choose = (suggestion: Suggestion) => {
    if (!token) {
      return;
    }
    const next =
      text.slice(0, token.start) + suggestion.insert + text.slice(caret);
    const position = token.start + suggestion.insert.length;
    setText(next);
    setCaret(position);
    requestAnimationFrame(() =>
      input.current?.setSelectionRange(position, position)
    );
  };

  const send = () => {
    const message = text.trim();
    if (!message && attachments.length === 0) {
      return;
    }
    void api.send(conversation.id, {
      text: message,
      attachments,
      replyTo: replyTo?.id,
    });
    setText("");
    setAttachments([]);
    actions.setReplyTo(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setHighlight(
          (current) =>
            (current + step + suggestions.length) % suggestions.length
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const picked = suggestions[highlight] ?? suggestions[0];
        if (picked) {
          choose(picked);
        }
        return;
      }
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      send();
    }
    if (event.key === "Escape" && replyTo) {
      actions.setReplyTo(null);
    }
  };

  const replyBot =
    replyTo && "botId" in replyTo
      ? bots.find((bot) => bot.id === replyTo.botId)
      : null;
  const canSend = text.trim() !== "" || attachments.length > 0;

  return (
    <div className="relative shrink-0 px-5 pt-1 pb-5">
      {suggestions.length > 0 && (
        <div className="animate-rise bg-raised shadow-float ring-line absolute right-5 bottom-full left-5 mb-1 max-h-64 overflow-y-auto rounded-2xl p-1.5 ring-1">
          {suggestions.map((suggestion, i) => (
            <button
              className={cx(
                "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left",
                i === highlight ? "bg-surface" : "hover:bg-surface/70"
              )}
              key={suggestion.key}
              onClick={() => choose(suggestion)}
              onMouseEnter={() => setHighlight(i)}
              type="button"
            >
              {suggestion.mark ? (
                <MarkGlyph mark={suggestion.mark} size={22} />
              ) : (
                <Sparkles className="text-fg-2" size={18} />
              )}
              <span className="text-[13.5px] font-medium">
                {suggestion.label}
              </span>
              {suggestion.hint ? (
                <span className="text-fg-3 truncate text-[12.5px]">
                  {suggestion.hint}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      )}

      {(replyTo || attachments.length > 0) && (
        <div className="mb-2 flex flex-wrap items-center gap-2 pl-12">
          {replyTo && (
            <div className="bg-surface text-fg-2 flex max-w-full min-w-0 items-center gap-2 rounded-full py-1 pr-1 pl-3 text-[12.5px]">
              <span className="truncate">
                Replying to {replyBot ? replyBot.name : "yourself"}:{" "}
                {"text" in replyTo
                  ? replyTo.text
                  : replyTo.kind === "file"
                    ? replyTo.file.name
                    : "message"}
              </span>
              <button
                className="hover:bg-surface-strong rounded-full p-1"
                onClick={() => actions.setReplyTo(null)}
                type="button"
              >
                <X size={12} />
              </button>
            </div>
          )}
          {attachments.map((file) => (
            <div className="relative" key={file.path}>
              <FileChip file={file} />
              <button
                aria-label={`Remove ${file.name}`}
                className="bg-raised ring-line absolute -top-1.5 -right-1.5 rounded-full p-1 shadow ring-1"
                onClick={() =>
                  setAttachments(
                    attachments.filter((other) => other.path !== file.path)
                  )
                }
                type="button"
              >
                <X size={10} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2.5">
        <button
          aria-label="Attach files"
          className="bg-surface text-fg hover:bg-surface-strong flex size-10 shrink-0 items-center justify-center rounded-full transition active:scale-95"
          onClick={() =>
            void api
              .pickAttachments()
              .then((picked) =>
                setAttachments((current) => [...current, ...picked])
              )
          }
          title="Attach files"
          type="button"
        >
          <Plus size={19} />
        </button>
        <Slot
          name="composer.actions"
          props={() => ({ conversation: modConversation(conversation, bots) })}
        />
        <div className="bg-surface flex min-h-10 flex-1 items-end rounded-[20px] pr-1 pl-4">
          {/* The composer is remounted per chat (keyed by the conversation), so drafts never leak between chats. */}
          <textarea
            autoFocus
            className="selectable placeholder:text-fg-3 [field-sizing:content] max-h-[200px] flex-1 resize-none bg-transparent py-[9px] text-[14.5px] leading-[1.45] outline-none"
            data-testid="composer"
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setHighlight(0);
            }}
            onKeyDown={onKeyDown}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            placeholder={placeholder}
            ref={input}
            rows={1}
            value={text}
          />
          {working && !canSend ? (
            <button
              aria-label="Stop"
              className="bg-accent text-accent-fg mb-1 flex size-8 shrink-0 items-center justify-center rounded-full transition active:scale-95"
              onClick={() => void api.stop(conversation.id)}
              title="Stop"
              type="button"
            >
              <Square fill="currentColor" size={11} />
            </button>
          ) : (
            <button
              aria-label="Send"
              className="bg-accent text-accent-fg disabled:bg-surface-strong disabled:text-fg-3 mb-1 flex size-8 shrink-0 items-center justify-center rounded-full transition active:scale-95"
              disabled={!canSend}
              onClick={send}
              title="Send"
              type="button"
            >
              <ArrowUp size={17} strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export const Composer = replaceable(
  "composer",
  BuiltInComposer,
  ({ conversation }, { bots }) => ({
    conversation: modConversation(conversation, bots),
  })
);
