import {
  AlarmClock,
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleStop,
  Copy,
  FileText,
  GitPullRequest,
  Globe,
  Info,
  KeyRound,
  Monitor,
  Plug,
  Puzzle,
  Reply,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Volume2,
} from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { DraftChangesView } from "@/components/draft-changes";
import { BotAvatar, MarkGlyph } from "@/components/mark";
import { Markdown } from "@/components/markdown";
import type { MenuEntry } from "@/components/menu";
import { closeMenu, openMenu } from "@/components/menu";
import { modMenuEntries, replaceable } from "@/components/mod-ui";
import { Button, cx } from "@/components/ui";
import { api } from "@/lib/bridge";
import { splitFences } from "@/lib/fences";
import { bytes, thoughtFor } from "@/lib/format";
import { fixIn } from "@/lib/settings-place";
import { isReading, readAloud, stopReading } from "@/lib/speech";
import {
  actions,
  findBot,
  useAuthor,
  useBot,
  useBotNames,
  useStore,
} from "@/lib/store";
import { splitMentions } from "@/shared/mentions";
import { modMessage } from "@/shared/mod-views";
import type {
  ApprovalItem,
  BotItem,
  ChoiceItem,
  ErrorItem,
  EventIcon,
  EventItem,
  FileItem,
  Item,
  TakeoverItem,
  ThoughtsItem,
  UserItem,
} from "@/shared/types";

const LETTERS = "ABCDEFGHIJ";
const REACTIONS = ["👍", "👎", "❤️", "😂", "🎉", "😮"];

/** What "Copy" puts on the clipboard for each kind of message. */
function copyText(item: Item) {
  switch (item.kind) {
    case "user":
    case "bot":
    case "thoughts":
    case "event":
    case "error":
      return item.text;
    case "file":
      return item.file.path;
    case "choice":
      return item.question;
    case "approval":
      return item.detail;
    case "takeover":
      return item.reason;
  }
}

/** A finished bot message can be read out loud; the one being read offers to stop. */
function speechEntries(item: Item): MenuEntry[] {
  if (item.kind !== "bot" || item.streaming) {
    return [];
  }
  const entry: MenuEntry = isReading(item.id)
    ? {
        label: "Stop reading",
        icon: <CircleStop size={15} />,
        onSelect: stopReading,
      }
    : {
        label: "Read aloud",
        icon: <Volume2 size={15} />,
        onSelect: () => readAloud(item.id, item.text),
      };
  return [entry];
}

/** Reactions, Reply, Copy, Read aloud and Mark as unread, like a long-press in Messages. */
export function messageMenu(event: React.MouseEvent, item: Item) {
  const text = copyText(item);
  const fromMods = modMenuEntries(item);
  openMenu(
    event,
    [
      {
        label: "Reply",
        icon: <Reply size={15} />,
        onSelect: () => actions.setReplyTo(item),
      },
      {
        label: "Copy",
        icon: <Copy size={15} />,
        onSelect: () => void navigator.clipboard.writeText(text),
      },
      ...speechEntries(item),
      {
        label: "Mark as unread",
        icon: <span className="bg-link size-2 rounded-full" />,
        onSelect: () => {
          void api.updateConversation(item.conversationId, { unread: true });
          void actions.select(null);
        },
      },
      ...(fromMods.length > 0
        ? [{ separator: true } as const, ...fromMods]
        : []),
    ],
    <div className="border-line mb-1 flex gap-0.5 border-b px-1 pb-1.5">
      {REACTIONS.map((emoji) => (
        <button
          className={cx(
            "flex size-9 items-center justify-center rounded-full text-[19px] transition hover:scale-110 hover:bg-surface",
            item.reaction === emoji && "bg-surface-strong"
          )}
          key={emoji}
          onClick={() => {
            void api.react(item.id, item.reaction === emoji ? null : emoji);
            closeMenu();
          }}
          type="button"
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

function Reaction({ emoji, side }: { emoji?: string; side: "left" | "right" }) {
  if (!emoji) {
    return null;
  }
  return (
    <span
      className={cx(
        "absolute -top-3 flex size-7 items-center justify-center rounded-full bg-raised text-[15px] shadow-float ring-1 ring-line",
        side === "right" ? "-left-3" : "-right-3"
      )}
    >
      {emoji}
    </span>
  );
}

function MentionText({ text }: { text: string }) {
  const names = useBotNames();
  return (
    <>
      {splitMentions(text, names).map((part) => (
        <span
          className={part.mention ? "font-semibold" : undefined}
          key={part.at}
        >
          {part.text}
        </span>
      ))}
    </>
  );
}

/** What you wrote, with fenced code (pasted, or piped in with `ngb ask`) shown as code. */
function UserText({ text }: { text: string }) {
  const segments = splitFences(text);
  if (!segments.some((segment) => segment.code)) {
    return <MentionText text={text} />;
  }
  return (
    <div className="prose-chat">
      {segments.map((segment) =>
        segment.code ? (
          <pre className="max-h-[24em] overflow-y-auto" key={segment.at}>
            <code>{segment.text}</code>
          </pre>
        ) : (
          <p key={segment.at}>
            <MentionText text={segment.text} />
          </p>
        )
      )}
    </div>
  );
}

export function UserBubble({
  item,
  quoted,
}: {
  item: UserItem;
  quoted?: Item;
}) {
  return (
    <div className="flex flex-col items-end gap-1">
      {item.attachments.map((file) => (
        <FileChip align="right" file={file} key={file.path} />
      ))}
      {item.text ? (
        <div
          className="bubble-user selectable bg-bubble-user chat-bubble text-chat relative max-w-[72%] break-words whitespace-pre-wrap text-white"
          data-item-id={item.id}
        >
          {quoted ? (
            <div className="text-chat-xs mb-1 truncate border-l-2 border-white/40 pl-2 text-white/75">
              {quotedText(quoted)}
            </div>
          ) : null}
          <UserText text={item.text} />
          <Reaction emoji={item.reaction} side="right" />
        </div>
      ) : null}
      {/* Sent with ngb (a terminal, a script, another agent), like "Delivered" in Messages. */}
      {item.source ? (
        <span className="text-fg-3 mr-1 text-[11px]">from {item.source}</span>
      ) : null}
    </div>
  );
}

function quotedText(item: Item) {
  switch (item.kind) {
    case "user":
    case "bot":
      return item.text;
    case "file":
      return item.file.name;
    case "choice":
      return item.question;
    default:
      return "Message";
  }
}

function BuiltInBotBubble({ item }: { item: BotItem }) {
  return (
    <div
      className="bg-bubble chat-bubble text-chat relative max-w-[72%] break-words"
      data-item-id={item.id}
    >
      <Markdown text={item.text} />
      {item.streaming ? (
        <span className="bg-fg-2 ml-0.5 inline-block h-[0.965em] w-[2px] translate-y-[0.14em] animate-[blink_1s_steps(1)_infinite]" />
      ) : null}
      <Reaction emoji={item.reaction} side="left" />
    </div>
  );
}

/**
 * What the bot reasoned on its way to the reply below, like Grok's Thoughts: a
 * quiet line that opens to the reasoning and folds it away again.
 */
export function ThoughtsLine({ item }: { item: ThoughtsItem }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex max-w-[72%] flex-col items-start">
      <button
        aria-expanded={open}
        className="text-chat-xs text-fg-3 hover:text-fg-2 ml-3 flex items-center gap-0.5 py-0.5 transition-colors"
        onClick={() => setOpen(!open)}
        type="button"
      >
        {item.streaming ? (
          <span className="animate-shimmer">Thinking…</span>
        ) : (
          thoughtFor(item.durationMs)
        )}
        <ChevronRight
          className={cx(
            "size-[calc(13px*var(--chat-scale))] transition-transform",
            open && "rotate-90"
          )}
        />
      </button>
      {open ? (
        <div className="animate-rise border-line text-chat-sm text-fg-2 mt-1 mb-1.5 ml-3 border-l-2 pl-3">
          <Markdown text={item.text} />
        </div>
      ) : null}
    </div>
  );
}

export const BotBubble = replaceable(
  "message.bot",
  BuiltInBotBubble,
  ({ item }) => ({ message: modMessage(item) })
);

export function FileChip({
  file,
  align = "left",
}: {
  file: { path: string; name: string; size: number };
  align?: "left" | "right";
}) {
  const extension = file.name.includes(".")
    ? (file.name.split(".").pop() ?? "").toLowerCase()
    : "";
  return (
    <button
      className={cx(
        "flex max-w-[300px] items-center gap-2.5 rounded-2xl bg-bubble py-2 pr-4 pl-2 text-left transition hover:bg-surface-strong",
        align === "right" && "self-end"
      )}
      onClick={() => actions.openModal({ kind: "file", path: file.path })}
      type="button"
    >
      <span className="bg-raised text-fg-2 ring-line flex h-9 w-8 items-center justify-center rounded-lg text-[9.5px] font-semibold uppercase ring-1">
        {extension === "md"
          ? "M↓"
          : extension.slice(0, 4) || <FileText size={14} />}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[13.5px] font-medium">
          {file.name}
        </span>
        <span className="text-fg-3 block text-[11.5px]">
          {bytes(file.size)}
        </span>
      </span>
    </button>
  );
}

export function FileMessage({ item }: { item: FileItem }) {
  return (
    <div data-item-id={item.id}>
      <FileChip file={item.file} />
    </div>
  );
}

export function ChoiceCard({ item }: { item: ChoiceItem }) {
  const answered = item.answer !== null;
  return (
    // The card's chrome scales with its text, like a bubble's.
    <div
      className="bg-bubble w-[min(calc(420px*var(--chat-scale)),72%)] rounded-[calc(19px*var(--chat-scale))] p-[calc(8px*var(--chat-scale))]"
      data-item-id={item.id}
    >
      <div className="selectable text-chat px-1.5 pt-0.5 pb-2">
        {item.question}
      </div>
      <div className="bg-raised overflow-hidden rounded-[calc(12px*var(--chat-scale))]">
        {item.options.map((option, i) => {
          const chosen = item.answer === i;
          return (
            <button
              className={cx(
                "flex min-h-10 w-full items-center gap-2.5 px-3 py-2 text-left text-chat-sm not-last:border-line not-last:border-b",
                !answered && "hover:bg-surface",
                answered && !chosen && "text-fg-3",
                chosen && "font-medium"
              )}
              disabled={answered}
              key={option}
              onClick={() => void api.answerChoice(item.id, i)}
              type="button"
            >
              <span
                className={cx(
                  "flex size-[calc(20px*var(--chat-scale))] shrink-0 items-center justify-center rounded-md text-[calc(11px*var(--chat-scale))]",
                  chosen ? "bg-accent text-accent-fg" : "bg-surface text-fg-2"
                )}
              >
                {chosen ? (
                  <Check
                    className="size-[calc(12px*var(--chat-scale))]"
                    strokeWidth={3}
                  />
                ) : (
                  LETTERS[i]
                )}
              </span>
              {option}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function StatusPill({
  tone,
  children,
}: {
  tone: "good" | "bad" | "muted";
  children: ReactNode;
}) {
  return (
    <span
      className={cx(
        "inline-flex h-6 items-center gap-1 rounded-full px-2.5 font-medium text-[12px]",
        tone === "good" && "bg-success/15 text-success",
        tone === "bad" && "bg-danger/12 text-danger",
        tone === "muted" && "bg-surface-strong text-fg-2"
      )}
    >
      {children}
    </span>
  );
}

export function ApprovalCard({ item }: { item: ApprovalItem }) {
  const bot = useAuthor(item.botId);
  const project = useStore((state) => {
    const projectId = findBot(state.bots, item.botId)?.projectId;
    return state.projects.find(({ id }) => id === projectId);
  });
  const pending = item.status === "pending";
  // A draft of a mod or theme.css shows its diff, which needs the room.
  const { changes } = item;
  return (
    <div
      className={cx(
        "bg-bubble rounded-[19px] p-3.5",
        changes ? "w-[min(560px,86%)]" : "w-[min(440px,78%)]"
      )}
      data-testid={changes ? "mod-changes" : undefined}
    >
      <div className="flex items-center gap-2 text-[14px] font-medium">
        <ShieldCheck className="text-fg-2" size={16} />
        Allow {bot?.name ?? "this bot"} to {item.title}?
      </div>
      {changes ? (
        <DraftChangesView changes={changes} pending={pending} />
      ) : (
        <pre className="selectable bg-raised ring-line mt-2.5 max-h-48 overflow-auto rounded-xl px-3 py-2 font-mono text-[12.5px] break-all whitespace-pre-wrap ring-1">
          {item.detail}
        </pre>
      )}
      {pending ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            onClick={() => void api.resolveApproval(item.id, "once")}
            size="sm"
            variant="primary"
          >
            {changes ? "Allow" : "Allow once"}
          </Button>
          {item.alwaysLabel ? (
            <Button
              className="bg-raised ring-line ring-1"
              onClick={() => void api.resolveApproval(item.id, "always")}
              size="sm"
            >
              Always allow{" "}
              <code className="font-mono text-[11.5px]">
                {item.alwaysLabel}
              </code>
            </Button>
          ) : null}
          <Button
            onClick={() => void api.resolveApproval(item.id, "deny")}
            size="sm"
            variant="ghost"
          >
            Deny
          </Button>
          {project && item.tool === "run_command" ? (
            <button
              className="text-link w-full pt-0.5 text-left text-[12.5px] hover:underline"
              onClick={async () => {
                await api.updateProject(project.id, { commandPolicy: "allow" });
                await api.resolveApproval(item.id, "once");
              }}
              type="button"
            >
              Allow all commands in {project.name}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="mt-3">
          {item.status === "allowed" && (
            <StatusPill tone="good">
              <Check size={12} strokeWidth={3} /> Allowed
            </StatusPill>
          )}
          {item.status === "denied" && (
            <StatusPill tone="bad">Denied</StatusPill>
          )}
          {item.status === "expired" && (
            <StatusPill tone="muted">Expired</StatusPill>
          )}
        </div>
      )}
    </div>
  );
}

export function TakeoverCard({ item }: { item: TakeoverItem }) {
  const bot = useAuthor(item.botId);
  const pending = item.status === "pending";
  return (
    <div className="bg-bubble w-[min(420px,78%)] rounded-[19px] p-3.5">
      <div className="flex items-center gap-2 text-[14px] font-medium">
        <KeyRound className="text-fg-2" size={16} />
        {bot?.name ?? "Your bot"} needs you on its computer
      </div>
      <p className="selectable text-fg-2 mt-1.5 text-[13.5px]">{item.reason}</p>
      {pending ? (
        <div className="mt-3 flex gap-2">
          <Button
            onClick={() => {
              actions.openComputer(item.botId);
              void api.setScreenControl(item.botId, "user");
            }}
            size="sm"
            variant="primary"
          >
            <Monitor size={14} /> Take over
          </Button>
          <Button
            className="bg-raised ring-line ring-1"
            onClick={() => void api.resolveTakeover(item.id)}
            size="sm"
          >
            Done, hand back
          </Button>
        </div>
      ) : (
        <div className="mt-3">
          {item.status === "done" ? (
            <StatusPill tone="good">Handed back</StatusPill>
          ) : (
            <StatusPill tone="muted">Expired</StatusPill>
          )}
        </div>
      )}
    </div>
  );
}

export const EVENT_ICONS: Record<EventIcon, ReactNode> = {
  routine: <AlarmClock size={13} />,
  "message-out": null,
  "message-in": null,
  memory: <Brain size={13} />,
  file: <FileText size={13} />,
  terminal: <SquareTerminal size={13} />,
  browser: <Globe size={13} />,
  skill: <Sparkles size={13} />,
  connector: <Plug size={13} />,
  spawn: null,
  retire: <CircleCheck size={13} />,
  git: <GitPullRequest size={13} />,
  info: <Info size={13} />,
  mod: <Puzzle size={13} />,
};

/** Events about another bot read as a sentence with that bot's mark inline. */
const TARGET_VERBS: Partial<Record<EventIcon, string>> = {
  "message-out": "Messaged",
  "message-in": "Message from",
  spawn: "Spawned",
};

function EventText({ item }: { item: EventItem }) {
  const target = useAuthor(item.targetBotId);
  const verb = TARGET_VERBS[item.icon];
  if (verb && target) {
    return (
      <>
        {verb}
        <MarkGlyph
          className="mx-0.5 inline-block"
          mark={target.mark}
          size={14}
        />
        <span className="text-fg-2">{target.name}</span>
      </>
    );
  }
  return (
    <>
      {EVENT_ICONS[item.icon]}
      <span>{item.text}</span>
    </>
  );
}

export function EventLine({ item }: { item: EventItem }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-center py-1">
      <button
        className={cx(
          "flex max-w-[80%] items-center gap-1.5 text-[12px] text-fg-3",
          item.detail && "hover:text-fg-2"
        )}
        disabled={!item.detail}
        onClick={() => setOpen(!open)}
        type="button"
      >
        <EventText item={item} />
        {item.detail ? (
          <ChevronDown
            className={cx("transition", open && "rotate-180")}
            size={12}
          />
        ) : null}
      </button>
      {open && item.detail ? (
        <div className="selectable animate-rise bg-surface text-fg-2 mt-1.5 max-w-[70%] rounded-xl px-3 py-2 text-[12.5px] whitespace-pre-wrap">
          {item.detail}
        </div>
      ) : null}
    </div>
  );
}

/** Several browser/terminal/file steps in a row collapse into one expandable line. */
export function ActivityLine({ items }: { items: EventItem[] }) {
  const [open, setOpen] = useState(false);
  const last = items.at(-1);
  if (!last) {
    return null;
  }
  if (items.length === 1) {
    return <EventLine item={last} />;
  }
  return (
    <div className="flex flex-col items-center py-1">
      <button
        className="text-fg-3 hover:text-fg-2 flex items-center gap-1.5 text-[12px]"
        onClick={() => setOpen(!open)}
        type="button"
      >
        {EVENT_ICONS[last.icon]}
        <span className="max-w-[420px] truncate">{last.text}</span>
        <span className="bg-surface rounded-full px-1.5 text-[11px]">
          +{items.length - 1}
        </span>
        <ChevronDown
          className={cx("transition", open && "rotate-180")}
          size={12}
        />
      </button>
      {open ? (
        <div className="animate-rise mt-1 flex flex-col items-center gap-0.5">
          {items.slice(0, -1).map((item) => (
            <span
              className="text-fg-3 flex items-center gap-1.5 text-[12px]"
              key={item.id}
            >
              {EVENT_ICONS[item.icon]}
              {item.text}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ErrorLine({ item }: { item: ErrorItem }) {
  // "Sign in from Settings → Models": one click there, rather than a hunt for it.
  const fix = fixIn(item.text);
  return (
    <div className="flex justify-center py-1">
      <div className="selectable bg-danger/10 text-danger flex max-w-[80%] items-start gap-1.5 rounded-xl px-3 py-2 text-[12.5px]">
        <AlertCircle className="mt-px shrink-0" size={14} />
        <span className="flex-1">{item.text}</span>
        {fix ? (
          <button
            className="ml-1 shrink-0 font-medium underline-offset-2 hover:underline"
            onClick={() =>
              actions.openModal({ kind: "settings", tab: fix.tab })
            }
            title={`Opens ${fix.where}`}
            type="button"
          >
            {fix.label}
          </button>
        ) : null}
        <button
          className="ml-1 shrink-0 font-medium underline-offset-2 hover:underline"
          onClick={() => void api.retry(item.conversationId)}
          type="button"
        >
          Try again
        </button>
      </div>
    </div>
  );
}

export function TypingBubble({ botId }: { botId: string }) {
  const bot = useBot(botId);
  if (!bot) {
    return null;
  }
  return (
    <div className="flex items-end gap-2">
      <BotAvatar mark={bot.mark} size={26} />
      <div
        className="bg-bubble flex h-9 items-center gap-1 rounded-[19px] px-3.5"
        title={`${bot.name} is working`}
      >
        {[0, 1, 2].map((dot) => (
          <span
            className="bg-fg-3 size-[7px] rounded-full"
            key={dot}
            style={{
              animation: `typing 1.2s ${dot * 0.15}s infinite ease-in-out`,
            }}
          />
        ))}
      </div>
    </div>
  );
}
