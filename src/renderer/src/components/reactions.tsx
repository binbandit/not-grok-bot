import { SmilePlus } from "lucide-react";
import type { ReactNode } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MarkGlyph } from "@/components/mark";
import { closeMenu, openMenu } from "@/components/menu";
import { cx, inputClass } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useAuthor, useStore } from "@/lib/store";
import type { Reactable } from "@/shared/reactions";
import {
  byEmoji,
  canReact,
  firstEmoji,
  humanReaction,
  TAPBACKS,
} from "@/shared/reactions";
import type { Item, Reaction } from "@/shared/types";

// Reactions hang off a message's top corner like tapbacks in Messages: the
// far corner of a bot's bubble, the near one of yours. Yours is blue, the
// bots' gray, each cut out of the bubble by a ring of the chat's background.
// Everything here is sized off the chat's text size, as bubbles are.

/** The emoji a stack shows at most, newest on top; its hover card lists everyone. */
const SHOWN = 3;
/** How far a card stays from the window's edges. */
const EDGE = 8;

/** The picker over the pointer: the tapbacks, and any emoji. */
export function openTapbacks(event: React.MouseEvent, item: Reactable) {
  openMenu(event, [], <TapbackPicker item={item} />);
}

/**
 * The tapbacks, with yours highlighted: choosing it again takes it off,
 * choosing another replaces it. The last button swaps the row for a field
 * that takes any emoji, from the Mac's emoji picker or typed.
 */
export function TapbackPicker({ item }: { item: Reactable }) {
  const mine = humanReaction(item)?.emoji;
  const [anyEmoji, setAnyEmoji] = useState(false);
  const choose = (emoji: string) => {
    void api.react(item.id, emoji === mine ? null : emoji);
    closeMenu();
  };
  if (anyEmoji) {
    return <AnyEmoji onPick={choose} />;
  }
  // An emoji of your own choosing sits with the tapbacks, so it can be taken off the same way.
  const offered: readonly string[] =
    mine && !(TAPBACKS as readonly string[]).includes(mine)
      ? [...TAPBACKS, mine]
      : TAPBACKS;
  return (
    <fieldset aria-label="React" className="flex items-center gap-0.5">
      {offered.map((emoji) => (
        <button
          aria-pressed={emoji === mine}
          className={cx(
            "flex size-9 items-center justify-center rounded-full text-[19px] leading-none transition hover:scale-110",
            emoji === mine ? "bg-bubble-user" : "hover:bg-surface"
          )}
          key={emoji}
          onClick={() => choose(emoji)}
          type="button"
        >
          {emoji}
        </button>
      ))}
      <button
        aria-label="Any emoji"
        className="text-fg-2 hover:bg-surface hover:text-fg flex size-9 items-center justify-center rounded-full transition"
        onClick={() => setAnyEmoji(true)}
        type="button"
      >
        <SmilePlus size={19} strokeWidth={1.75} />
      </button>
    </fieldset>
  );
}

/** A field for any emoji: the Mac's emoji picker opens over it, and typing or pasting one works too. */
function AnyEmoji({ onPick }: { onPick: (emoji: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.focus();
    void api.showEmojiPanel();
  }, []);
  return (
    <input
      aria-label="Any emoji"
      className={cx(inputClass, "h-9 w-[264px]")}
      onChange={(event) => {
        const emoji = firstEmoji(event.target.value);
        if (emoji) {
          onPick(emoji);
        }
      }}
      placeholder="Pick or type an emoji"
      ref={field}
    />
  );
}

/** One emoji of a stack: blue when it's yours, with a count when several chose it. */
function Tapback({
  emoji,
  who,
  overlaps,
  side,
}: {
  emoji: string;
  who: Reaction[];
  /** It sits partly over the one before it. */
  overlaps: boolean;
  side: "left" | "right";
}) {
  const mine = who.some((reaction) => !reaction.botId);
  return (
    <span
      className={cx(
        "ring-bg flex h-[calc(30px*var(--chat-scale))] min-w-[calc(30px*var(--chat-scale))] items-center justify-center gap-[calc(2px*var(--chat-scale))] rounded-full px-[calc(7px*var(--chat-scale))] ring-2",
        mine ? "bg-bubble-user text-white" : "bg-bubble text-fg-2",
        overlaps &&
          (side === "right"
            ? "-ml-[calc(6px*var(--chat-scale))]"
            : "-mr-[calc(6px*var(--chat-scale))]")
      )}
    >
      <span className="text-[calc(16px*var(--chat-scale))] leading-none">
        {emoji}
      </span>
      {who.length > 1 ? (
        <span className="text-[calc(11.5px*var(--chat-scale))] leading-none font-semibold tabular-nums">
          {who.length}
        </span>
      ) : null}
    </span>
  );
}

/** "You", or the bot's name with its mark. */
function Reactor({ reaction }: { reaction: Reaction }) {
  const bot = useAuthor(reaction.botId);
  return (
    <div className="flex h-6 items-center gap-2 whitespace-nowrap">
      <span className="w-5 text-center text-[15px] leading-none">
        {reaction.emoji}
      </span>
      {reaction.botId ? (
        <span className="flex items-center gap-1.5">
          {bot ? <MarkGlyph mark={bot.mark} size={14} /> : null}
          {bot?.name ?? "A bot"}
        </span>
      ) : (
        "You"
      )}
    </div>
  );
}

/** Who reacted, newest last, above the stack (below it when there's no room above). */
function WhoReacted({
  anchor,
  reactions,
}: {
  anchor: DOMRect;
  reactions: Reaction[];
}) {
  const card = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(anchor.left + anchor.width / 2);
  useLayoutEffect(() => {
    const width = card.current?.offsetWidth ?? 0;
    const centered = anchor.left + anchor.width / 2 - width / 2;
    setLeft(
      Math.max(EDGE, Math.min(centered, window.innerWidth - width - EDGE))
    );
  }, [anchor]);
  const above = anchor.top > 120;
  return createPortal(
    <div
      className={cx(
        "animate-rise bg-raised text-fg shadow-float ring-line pointer-events-none fixed z-[70] rounded-xl px-2.5 py-1.5 text-[12.5px] ring-1",
        above && "-translate-y-full"
      )}
      ref={card}
      role="tooltip"
      style={{
        left,
        top: above ? anchor.top - 6 : anchor.bottom + 6,
      }}
    >
      {reactions.map((reaction) => (
        <Reactor key={reaction.botId ?? "you"} reaction={reaction} />
      ))}
    </div>,
    document.body
  );
}

/** The reactions pinned to a message's top corner, overlapping it. */
function ReactionStack({
  item,
  side,
}: {
  item: Reactable;
  side: "left" | "right";
}) {
  const [hovered, setHovered] = useState<DOMRect | null>(null);
  const reactions = item.reactions ?? [];
  const stacks = byEmoji(reactions)
    .toSorted((a, b) => (a.who.at(-1)?.at ?? 0) - (b.who.at(-1)?.at ?? 0))
    .slice(-SHOWN);
  const names = useStore((state) => state.bots);
  if (stacks.length === 0) {
    return null;
  }
  const label = reactions
    .map(
      (reaction) =>
        `${reaction.emoji} ${reaction.botId ? (names.find((bot) => bot.id === reaction.botId)?.name ?? "A bot") : "You"}`
    )
    .join(", ");
  return (
    <>
      <button
        aria-label={`Reactions: ${label}`}
        className={cx(
          "absolute top-[calc(-19px*var(--chat-scale))] z-10 flex",
          side === "right"
            ? "left-[calc(100%-15px*var(--chat-scale))]"
            : "right-[calc(100%-15px*var(--chat-scale))] flex-row-reverse"
        )}
        data-testid="reactions"
        onClick={(event) => {
          setHovered(null);
          openTapbacks(event, item);
        }}
        onMouseEnter={(event) =>
          setHovered(event.currentTarget.getBoundingClientRect())
        }
        onMouseLeave={() => setHovered(null)}
        type="button"
      >
        {stacks.map(({ emoji, who }, i) => (
          <Tapback
            emoji={emoji}
            key={emoji}
            overlaps={i > 0}
            side={side}
            who={who}
          />
        ))}
      </button>
      {hovered ? <WhoReacted anchor={hovered} reactions={reactions} /> : null}
    </>
  );
}

/** Shown beside a message on hover: opens the tapbacks. */
function ReactButton({
  item,
  side,
}: {
  item: Reactable;
  side: "left" | "right";
}) {
  return (
    <button
      aria-label="React"
      className={cx(
        "text-fg-3 hover:bg-surface hover:text-fg-2 absolute bottom-[calc(5px*var(--chat-scale))] flex size-[calc(26px*var(--chat-scale))] items-center justify-center rounded-full opacity-0 transition group-hover/message:opacity-100 focus-visible:opacity-100",
        side === "right" ? "left-full ml-1" : "right-full mr-1"
      )}
      onClick={(event) => openTapbacks(event, item)}
      type="button"
    >
      <SmilePlus
        className="size-[calc(16px*var(--chat-scale))]"
        strokeWidth={1.75}
      />
    </button>
  );
}

/**
 * A message that takes reactions: its stack on the `side` corner, room above
 * for it, and a react button beside it on hover. A message outside any chat
 * (a preview in Settings) only shows them.
 */
export function WithReactions({
  item,
  side,
  className,
  children,
}: {
  item: Item;
  side: "left" | "right";
  className?: string;
  children: ReactNode;
}) {
  if (!canReact(item)) {
    return <div className={className}>{children}</div>;
  }
  const reacted = (item.reactions?.length ?? 0) > 0;
  return (
    <div
      className={cx(
        "group/message relative",
        reacted && "mt-[calc(17px*var(--chat-scale))]",
        className
      )}
      data-testid="message"
    >
      {children}
      <ReactionStack item={item} side={side} />
      {item.conversationId ? <ReactButton item={item} side={side} /> : null}
    </div>
  );
}
