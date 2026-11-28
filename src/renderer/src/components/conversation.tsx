import { Info, Monitor } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Composer } from "@/components/composer";
import { BotAvatar, GroupAvatar, MarkGlyph } from "@/components/mark";
import {
  ActivityLine,
  ApprovalCard,
  BotBubble,
  ChoiceCard,
  ErrorLine,
  EventLine,
  FileMessage,
  messageMenu,
  TakeoverCard,
  ThoughtsLine,
  TypingBubble,
  UserBubble,
} from "@/components/messages";
import { replaceable, Slot } from "@/components/mod-ui";
import { QuietRunLine } from "@/components/quiet-run";
import { conversationTitle } from "@/components/sidebar";
import { Starters } from "@/components/starters";
import { cx, IconButton } from "@/components/ui";
import { separatorTime, startOfDay } from "@/lib/format";
import { useSlot } from "@/lib/mod-ui";
import { actions, useAuthor, useStore } from "@/lib/store";
import { modConversation, modMessage } from "@/shared/mod-views";
import type { Bot, Conversation, EventItem, Item } from "@/shared/types";

const SEPARATOR_GAP_MS = 15 * 60_000;
/** Rows drawn when a chat opens: a few screens' worth. */
const FIRST_ROWS = 60;
/** Rows drawn each time the reader nears the top of what's drawn. */
const MORE_ROWS = 40;
const ACTIVITY_ICONS = new Set(["browser", "terminal", "file"]);

type Row =
  | { kind: "separator"; key: string; time: number }
  | { kind: "item"; key: string; item: Item }
  | { kind: "activity"; key: string; items: EventItem[] };

/** Adds time separators and folds runs of low-level activity into one row. */
function toRows(items: Item[]): Row[] {
  const rows: Row[] = [];
  let previousTime = 0;
  for (const item of items) {
    if (item.createdAt - previousTime > SEPARATOR_GAP_MS) {
      rows.push({
        kind: "separator",
        key: `separator-${item.id}`,
        time: item.createdAt,
      });
    }
    previousTime = item.createdAt;
    const last = rows.at(-1);
    if (item.kind === "event" && ACTIVITY_ICONS.has(item.icon)) {
      if (last?.kind === "activity" && last.items[0]?.botId === item.botId) {
        last.items.push(item);
      } else {
        rows.push({
          kind: "activity",
          key: `activity-${item.id}`,
          items: [item],
        });
      }
      continue;
    }
    rows.push({ kind: "item", key: item.id, item });
  }
  return rows;
}

const authorOf = (row: Row | undefined) =>
  row?.kind === "item" &&
  (row.item.kind === "bot" ||
    row.item.kind === "thoughts" ||
    row.item.kind === "file" ||
    row.item.kind === "choice" ||
    row.item.kind === "approval" ||
    row.item.kind === "takeover")
    ? row.item.botId
    : row?.kind === "item" && row.item.kind === "user"
      ? "user"
      : null;

function BuiltInHeader({
  conversation,
  members,
}: {
  conversation: Conversation;
  members: Bot[];
}) {
  const bots = useStore((state) => state.bots);
  const panel = useStore((state) => state.panel);
  const [first] = members;
  return (
    <header className="drag relative flex h-[54px] shrink-0 items-center justify-end gap-1 px-3">
      <button
        className="bg-surface hover:bg-surface-strong absolute left-1/2 flex h-9 max-w-[50%] -translate-x-1/2 items-center gap-2 rounded-full pr-4 pl-1.5 transition"
        onClick={() => actions.togglePanel("details")}
        type="button"
      >
        {/* Keyed by chat, so the mark says hi each time a chat opens. */}
        {conversation.kind === "group" ? (
          <GroupAvatar
            key={conversation.id}
            members={members}
            react
            size={26}
          />
        ) : (
          first && (
            <MarkGlyph
              key={conversation.id}
              mark={first.mark}
              react
              size={24}
            />
          )
        )}
        <span className="truncate text-[14px] font-semibold">
          {conversationTitle(conversation, bots)}
        </span>
      </button>
      <Slot
        name="chat.header"
        props={() => ({ conversation: modConversation(conversation, bots) })}
      />
      {first ? (
        <IconButton
          className={cx(panel === "computer" && "bg-surface")}
          label="Computer view"
          onClick={() => {
            actions.openComputer(first.id);
            if (panel === "computer") {
              actions.togglePanel("computer");
            }
          }}
          shortcut="⇧⌘C"
        >
          <Monitor size={17} />
        </IconButton>
      ) : null}
      <IconButton
        className={cx(panel === "details" && "bg-surface")}
        label="Details"
        onClick={() => actions.togglePanel("details")}
        shortcut="⌘I"
      >
        <Info size={17} />
      </IconButton>
    </header>
  );
}

const Header = replaceable(
  "chat.header",
  BuiltInHeader,
  ({ conversation }, { bots }) => ({
    conversation: modConversation(conversation, bots),
  })
);

function BuiltInEmptyState({
  conversation,
  members,
}: {
  conversation: Conversation;
  members: Bot[];
}) {
  const [first] = members;
  if (conversation.kind === "group") {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 pb-10 text-center">
        <GroupAvatar members={members} size={76} />
        <p className="text-fg-2 text-[13px]">
          @mention a bot to bring them in.
          <br />
          {first?.name} answers when nobody is mentioned.
        </p>
        <Slot
          name="chat.empty"
          props={() => ({
            conversation: modConversation(conversation, members),
          })}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-10 text-center">
      {first ? <BotAvatar mark={first.mark} size={76} /> : null}
      <div className="mt-2 text-[17px] font-semibold">{first?.name}</div>
      <div className="text-fg-2 text-[13px]">{first?.role}</div>
      <Slot
        name="chat.empty"
        props={() => ({ conversation: modConversation(conversation, members) })}
        wrap="mt-3"
      />
    </div>
  );
}

const EmptyState = replaceable(
  "chat.empty",
  BuiltInEmptyState,
  ({ conversation, members }) => ({
    conversation: modConversation(conversation, members),
  })
);

type BotAuthored = Extract<
  Item,
  {
    botId: string;
    kind: "bot" | "thoughts" | "file" | "choice" | "approval" | "takeover";
  }
>;

function BotMessageBody({ item }: { item: BotAuthored }) {
  switch (item.kind) {
    case "bot":
      return <BotBubble item={item} />;
    case "thoughts":
      return <ThoughtsLine item={item} />;
    case "file":
      return <FileMessage item={item} />;
    case "choice":
      return <ChoiceCard item={item} />;
    case "approval":
      return <ApprovalCard item={item} />;
    case "takeover":
      return <TakeoverCard item={item} />;
  }
}

/**
 * In groups, bubbles carry a name and, like Messages, an avatar beside the last
 * one in a run. When another bot drops into a direct chat (a task bot reporting
 * to its chief), it stays in line with the chat's own bot and is named with a
 * small mark instead, so the left edge doesn't zigzag.
 */
function BotMessage({
  item,
  labelled,
  inline,
  showName,
  showAvatar,
}: {
  item: BotAuthored;
  labelled: boolean;
  inline: boolean;
  showName: boolean;
  showAvatar: boolean;
}) {
  const bot = useAuthor(item.botId);
  if (inline) {
    return (
      <div className="flex flex-col">
        {showName && bot ? (
          <span className="text-fg-3 mb-1 ml-3 flex items-center gap-1.5 text-[11.5px]">
            <MarkGlyph mark={bot.mark} size={14} />
            {bot.name}
          </span>
        ) : null}
        <div className="flex">
          <BotMessageBody item={item} />
        </div>
      </div>
    );
  }
  return (
    <div className={cx("flex flex-col", labelled && "pl-9")}>
      {showName && bot ? (
        <span className="text-fg-3 mb-1 ml-3 text-[11.5px]">{bot.name}</span>
      ) : null}
      <div className="relative flex">
        {showAvatar && bot ? (
          <span className="absolute bottom-0 -left-9">
            <MarkGlyph mark={bot.mark} size={28} />
          </span>
        ) : null}
        <BotMessageBody item={item} />
      </div>
    </div>
  );
}

function TimelineItem({
  item,
  previousAuthor,
  nextAuthor,
  directBotId,
  quoted,
}: {
  item: Item;
  previousAuthor: string | null;
  nextAuthor: string | null;
  /** The chat's own bot, whose messages need no label. */
  directBotId: string | null;
  quoted: Item | undefined;
}) {
  switch (item.kind) {
    case "user":
      return <UserBubble item={item} quoted={quoted} />;
    case "event":
      return item.quietRun ? (
        <QuietRunLine item={item} run={item.quietRun} />
      ) : (
        <EventLine item={item} />
      );
    case "error":
      return <ErrorLine item={item} />;
    default: {
      const labelled = item.botId !== directBotId;
      return (
        <BotMessage
          inline={directBotId !== null}
          item={item}
          labelled={labelled}
          // A mark sits beside a message, never beside a line of thoughts.
          showAvatar={
            labelled && nextAuthor !== item.botId && item.kind !== "thoughts"
          }
          showName={labelled && previousAuthor !== item.botId}
        />
      );
    }
  }
}

/** Whether a rebuilt row shows the same as before: rows are made anew on every change, the items in them aren't. */
function sameRow(before: Row, after: Row) {
  switch (before.kind) {
    case "item":
      return after.kind === "item" && before.item === after.item;
    case "activity":
      return (
        after.kind === "activity" &&
        before.items.length === after.items.length &&
        before.items.every((item, i) => item === after.items[i])
      );
    case "separator":
      return after.kind === "separator" && before.time === after.time;
  }
}

/** A mod's footer under a message. It follows the chat and the team, so it's only there while a mod fills the slot. */
function MessageFooter({ item }: { item: Item }) {
  const conversation = useStore((state) =>
    state.conversations.find(({ id }) => id === item.conversationId)
  );
  const bots = useStore((state) => state.bots);
  if (!conversation) {
    return null;
  }
  return (
    <Slot
      name="message.footer"
      props={() => ({
        message: modMessage(item),
        conversation: modConversation(conversation, bots),
      })}
      wrap={cx("mt-1 flex", item.kind === "user" && "justify-end")}
    />
  );
}

type RowProps = {
  row: Row;
  previousAuthor: string | null;
  nextAuthor: string | null;
  directBotId: string | null;
  quoted: Item | undefined;
  /** Whether a mod adds a footer under each message. */
  footers: boolean;
  /** The day it is, so a separator's "Today" becomes "Yesterday" overnight. */
  today: number;
};

/**
 * One row of the timeline. A long chat has thousands, and a word streaming
 * into the last one mustn't redraw the rest, so a row only renders again
 * when what it shows changed.
 */
const TimelineRow = memo(
  function TimelineRowView({
    row,
    previousAuthor,
    nextAuthor,
    directBotId,
    quoted,
    footers,
  }: RowProps) {
    if (row.kind === "separator") {
      return (
        <div className="text-fg-3 mt-4 mb-1 text-center text-[11.5px]">
          {separatorTime(row.time)}
        </div>
      );
    }
    if (row.kind === "activity") {
      return (
        <div className="mt-1.5">
          <ActivityLine items={row.items} />
        </div>
      );
    }
    const author = authorOf(row);
    const gap =
      author !== null && author === previousAuthor ? "mt-[3px]" : "mt-2.5";
    return (
      <div className={gap}>
        <TimelineItem
          directBotId={directBotId}
          item={row.item}
          nextAuthor={nextAuthor}
          previousAuthor={previousAuthor}
          quoted={quoted}
        />
        {footers ? <MessageFooter item={row.item} /> : null}
      </div>
    );
  },
  (before, after) =>
    sameRow(before.row, after.row) &&
    before.previousAuthor === after.previousAuthor &&
    before.nextAuthor === after.nextAuthor &&
    before.directBotId === after.directBotId &&
    before.quoted === after.quoted &&
    before.footers === after.footers &&
    before.today === after.today
);

export function ConversationView({
  conversation,
}: {
  conversation: Conversation;
}) {
  const items = useStore((state) => state.items[conversation.id]);
  const bots = useStore((state) => state.bots);
  const workingIds = useStore((state) => state.working[conversation.id]);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef<boolean>(true);
  const footers = useSlot("message.footer").length > 0;

  const members = conversation.botIds.flatMap(
    (id) => bots.find((bot) => bot.id === id) ?? []
  );
  const rows = useMemo(() => toRows(items ?? []), [items]);
  // Streaming text, or "Thinking…", already shows a bot is at work.
  const streamingBots = new Set(
    (items ?? []).flatMap((item) =>
      (item.kind === "bot" || item.kind === "thoughts") && item.streaming
        ? [item.botId]
        : []
    )
  );
  const typing = (workingIds ?? []).filter((id) => !streamingBots.has(id));
  const byId = useMemo(
    () => new Map((items ?? []).map((item) => [item.id, item])),
    [items]
  );

  // A chat opens on its latest rows; older ones are drawn as the reader
  // scrolls up to them, like Messages loading history, so a long chat opens
  // as fast as a short one. How many wait above is fixed once the messages
  // arrive, so new ones at the bottom never push old ones off the top, and
  // never more than leaves the latest rows drawn, should the chat shrink.
  const undrawnAtOpen = useRef<number | null>(null);
  if (undrawnAtOpen.current === null && items) {
    undrawnAtOpen.current = Math.max(0, rows.length - FIRST_ROWS);
  }
  const [drawnAbove, setDrawnAbove] = useState(0);
  const undrawn = Math.min(
    Math.max(0, (undrawnAtOpen.current ?? 0) - drawnAbove),
    Math.max(0, rows.length - FIRST_ROWS)
  );
  /** The scroll position from the bottom to keep while older rows go in above. */
  const keepFromBottom = useRef<number | null>(null);
  const drawOlderNearTop = (element: HTMLElement) => {
    if (undrawn > 0 && element.scrollTop < element.clientHeight) {
      keepFromBottom.current = element.scrollHeight - element.scrollTop;
      setDrawnAbove((drawn) => drawn + MORE_ROWS);
    }
  };

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      return;
    }
    if (keepFromBottom.current !== null) {
      // Older rows went in above: what the reader was looking at stays put
      // (the browser's scroll anchoring may have seen to it already).
      const top = element.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
      if (Math.abs(element.scrollTop - top) > 1) {
        element.scrollTop = top;
      }
    } else if (pinned.current) {
      // Stick to the bottom while new messages arrive, unless the reader scrolled up.
      element.scrollTop = element.scrollHeight;
    }
    // Rows too short to reach a screen above the reader: draw more.
    drawOlderNearTop(element);
  });
  // A message opened from search: draw down to it, then scroll it into view and flash it.
  const focusItemId = useStore((state) => state.focusItemId);
  const focusRow = focusItemId
    ? rows.findIndex((row) =>
        row.kind === "item"
          ? row.item.id === focusItemId
          : row.kind === "activity" &&
            row.items.some(({ id }) => id === focusItemId)
      )
    : -1;
  if (focusRow !== -1 && focusRow < undrawn) {
    setDrawnAbove((undrawnAtOpen.current ?? 0) - focusRow);
  }
  useLayoutEffect(() => {
    const element = focusItemId
      ? scroller.current?.querySelector<HTMLElement>(
          `[data-item-id="${focusItemId}"]`
        )
      : null;
    if (!element) {
      // Older than what this chat loads: it opens at the bottom as usual.
      if (focusItemId && items && focusRow === -1) {
        useStore.setState({ focusItemId: null });
      }
      return;
    }
    pinned.current = false;
    element.scrollIntoView({ block: "center" });
    element.classList.add("found");
    element.addEventListener(
      "animationend",
      () => element.classList.remove("found"),
      { once: true }
    );
    useStore.setState({ focusItemId: null });
  });

  const directBotId =
    conversation.kind === "direct" ? (conversation.botIds[0] ?? null) : null;
  const today = startOfDay(Date.now());

  return (
    <section className="bg-bg flex min-w-0 flex-1 flex-col">
      <Header conversation={conversation} members={members} />
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/noNoninteractiveElementInteractions: delegated right-click menu for the message bubbles inside, like long-press in Messages. */}
      <div
        className="min-h-0 flex-1 [scrollbar-gutter:stable_both-edges] overflow-y-auto px-6 pt-2 pb-4"
        data-testid="timeline"
        onContextMenu={(event) => {
          // One handler for every bubble: find the message that was right-clicked.
          const id = (event.target as HTMLElement)
            .closest("[data-item-id]")
            ?.getAttribute("data-item-id");
          const item = id ? byId.get(id) : undefined;
          if (item) {
            messageMenu(event, item);
          }
        }}
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current =
            element.scrollHeight - element.scrollTop - element.clientHeight <
            80;
          drawOlderNearTop(element);
        }}
        ref={scroller}
      >
        <div className="mx-auto flex min-h-full max-w-[860px] flex-col">
          {items && items.length === 0 && typing.length === 0 && (
            <EmptyState conversation={conversation} members={members} />
          )}
          {rows.slice(undrawn).map((row, drawn) => (
            <TimelineRow
              directBotId={directBotId}
              footers={footers}
              key={row.key}
              nextAuthor={authorOf(rows[undrawn + drawn + 1])}
              previousAuthor={authorOf(rows[undrawn + drawn - 1])}
              quoted={
                row.kind === "item" &&
                row.item.kind === "user" &&
                row.item.replyTo
                  ? byId.get(row.item.replyTo)
                  : undefined
              }
              row={row}
              today={today}
            />
          ))}
          {typing.map((botId) => (
            <div className="mt-2.5" key={botId}>
              <TypingBubble botId={botId} />
            </div>
          ))}
        </div>
      </div>
      <Starters bot={members[0]} conversation={conversation} items={items} />
      <Composer conversation={conversation} />
    </section>
  );
}
