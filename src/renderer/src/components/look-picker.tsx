import { Shuffle } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { MarkGlyph } from "@/components/mark";
import { Button, cx, Segmented } from "@/components/ui";
import { useStore } from "@/lib/store";
import { eyesOf, MARK_COLOR_NAMES, markOf, suggestMark } from "@/shared/marks";
import type { Mark, MarkEyes } from "@/shared/types";
import { MARK_COLORS, MARK_EYES, MARK_SHAPES } from "@/shared/types";

// Picks a bot's look. Thousands of looks fit a small card by showing one part
// at a time (color, shape or eyes), each drawn on the bot as it is now, and
// Shuffle deals a whole new look that stands out from the rest of the team.

type Part = "color" | "shape" | "eyes";

const PARTS: { value: Part; label: string }[] = [
  { value: "color", label: "Color" },
  { value: "shape", label: "Shape" },
  { value: "eyes", label: "Eyes" },
];

const EYES_NAMES: Record<MarkEyes, string> = {
  slanted: "Slanted eyes",
  dots: "Round eyes",
  wide: "Wide eyes",
  glance: "Side glance",
  happy: "Happy eyes",
  sleepy: "Sleepy eyes",
  wink: "Wink",
  sparkle: "Sparkly eyes",
};

const named = (name: string) => name[0]?.toUpperCase() + name.slice(1);

/** One choice: drawn on the bot, with its name on hover. */
function Choice({
  label,
  picked,
  onPick,
  className,
  children,
}: {
  label: string;
  picked: boolean;
  onPick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={picked}
      className={cx(
        "transition hover:bg-surface-strong",
        picked && "bg-raised ring-1 ring-line",
        className
      )}
      onClick={onPick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}

export function LookPicker({
  mark,
  onChange,
}: {
  mark: Mark;
  onChange: (mark: Mark) => void;
}) {
  const [part, setPart] = useState<Part>("color");
  const change = (patch: Partial<Mark>) =>
    onChange(markOf({ ...mark, ...patch }));
  // Read when it's pressed, so the picker doesn't redraw for every teammate's change.
  const shuffle = () =>
    onChange(
      suggestMark([...useStore.getState().bots.map((bot) => bot.mark), mark])
    );

  return (
    <div data-testid="look-picker">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Segmented onChange={setPart} options={PARTS} value={part} />
        <Button onClick={shuffle} size="sm" title="A new look">
          <Shuffle size={13} />
          Shuffle
        </Button>
      </div>
      {/* As tall as the tallest part, so switching parts doesn't move what's below. */}
      <div className="bg-surface flex min-h-[136px] items-center justify-center rounded-2xl p-3">
        {part === "color" ? (
          <div className="grid w-full grid-cols-7 justify-items-center gap-y-3">
            {MARK_COLOR_NAMES.map((color) => (
              <button
                aria-label={named(color)}
                aria-pressed={mark.color === color}
                className={cx(
                  "size-7 rounded-full transition hover:scale-110",
                  // Black would vanish on a dark sheet without the marks' outline.
                  color === "black" && "mark-black",
                  // Ringed in its own color; in dark, navy or black rings would
                  // vanish, so every ring there is the same light gray.
                  mark.color === color &&
                    "ring-2 ring-[var(--swatch)] ring-offset-2 ring-offset-surface dark:ring-fg-2"
                )}
                key={color}
                onClick={() => change({ color })}
                style={{
                  background: MARK_COLORS[color],
                  ["--swatch" as string]: MARK_COLORS[color],
                }}
                title={named(color)}
                type="button"
              />
            ))}
          </div>
        ) : null}
        {part === "shape" ? (
          <div className="grid w-full grid-cols-8 justify-items-center gap-y-3">
            {MARK_SHAPES.map((shape) => (
              <Choice
                className="rounded-full p-1"
                key={shape}
                label={named(shape)}
                onPick={() => change({ shape })}
                picked={mark.shape === shape}
              >
                <MarkGlyph mark={{ ...mark, shape }} size={30} />
              </Choice>
            ))}
          </div>
        ) : null}
        {part === "eyes" ? (
          <div className="grid w-full grid-cols-4 justify-items-center gap-y-2">
            {MARK_EYES.map((eyes) => (
              <Choice
                className="rounded-2xl p-1.5"
                key={eyes}
                label={EYES_NAMES[eyes]}
                onPick={() => change({ eyes })}
                picked={eyesOf(mark) === eyes}
              >
                <MarkGlyph mark={markOf({ ...mark, eyes })} size={40} />
              </Choice>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
