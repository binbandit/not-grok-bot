import type { ReactNode } from "react";
import { cx } from "@/components/ui";
import type { Mark, MarkShape } from "@/shared/types";
import { MARK_COLORS } from "@/shared/types";

// A bot's mark: a colored shape with two eyes. Drawn on a 100×100 grid.
// Marks come alive a little: one hops and blinks when its chat opens (`react`),
// and its eyes glance up when the pointer is over a `mark-host` (styles.css).

type ShapeDef = {
  body: (fill: string) => ReactNode;
  eyes: { y: number; gap?: number };
};

const rounded = (points: string, fill: string, radius: number) => (
  <polygon
    fill={fill}
    points={points}
    stroke={fill}
    strokeLinejoin="round"
    strokeWidth={radius}
  />
);

const SHAPES: Record<MarkShape, ShapeDef> = {
  circle: {
    body: (fill) => <circle cx="50" cy="50" fill={fill} r="45" />,
    eyes: { y: 46 },
  },
  blob: {
    body: (fill) => (
      <path
        d="M53 6c25 1 42 19 41 45-1 27-21 44-47 43C22 93 5 75 6 49 7 24 27 5 53 6Z"
        fill={fill}
      />
    ),
    eyes: { y: 46 },
  },
  square: {
    body: (fill) => (
      <rect fill={fill} height="86" rx="27" width="86" x="7" y="7" />
    ),
    eyes: { y: 47 },
  },
  pill: {
    body: (fill) => (
      <rect fill={fill} height="54" rx="27" width="94" x="3" y="23" />
    ),
    eyes: { y: 50, gap: 20 },
  },
  triangle: {
    body: (fill) => rounded("50,16 88,82 12,82", fill, 16),
    eyes: { y: 60 },
  },
  hexagon: {
    body: (fill) => rounded("50,10 86,31 86,69 50,90 14,69 14,31", fill, 10),
    eyes: { y: 49 },
  },
  cloud: {
    body: (fill) => (
      <g fill={fill}>
        <circle cx="34" cy="58" r="24" />
        <circle cx="57" cy="40" r="28" />
        <circle cx="72" cy="62" r="21" />
        <rect height="30" rx="15" width="60" x="20" y="54" />
      </g>
    ),
    eyes: { y: 54 },
  },
  drop: {
    body: (fill) => (
      <path
        d="M50 5C57 20 86 40 86 63c0 19-16 32-36 32S14 82 14 63C14 40 43 20 50 5Z"
        fill={fill}
      />
    ),
    eyes: { y: 64 },
  },
};

export function MarkGlyph({
  mark,
  size = 40,
  className,
  react = false,
  delay = 0,
}: {
  mark: Mark;
  size?: number;
  className?: string;
  /** Hop and blink. Plays when this turns on, or on mount while on. */
  react?: boolean;
  /** Seconds before reacting, to stagger a group's marks. */
  delay?: number;
}) {
  const shape = SHAPES[mark.shape];
  const fill = MARK_COLORS[mark.color];
  const gap = shape.eyes.gap ?? 17;
  return (
    <svg
      aria-hidden
      className={cx(
        mark.color === "black" && "mark-black",
        react && "mark-react",
        className
      )}
      height={size}
      style={delay ? { animationDelay: `${delay}s` } : undefined}
      viewBox="0 0 100 100"
      width={size}
    >
      {shape.body(fill)}
      <g className="mark-gaze">
        <g
          className="mark-eyes"
          fill="#fff"
          style={delay ? { animationDelay: `${delay}s` } : undefined}
        >
          <rect
            height="17"
            rx="4"
            transform={`rotate(14 ${50 - gap / 2} ${shape.eyes.y})`}
            width="8"
            x={50 - gap / 2 - 4}
            y={shape.eyes.y - 8.5}
          />
          <rect
            height="17"
            rx="4"
            transform={`rotate(14 ${50 + gap / 2} ${shape.eyes.y})`}
            width="8"
            x={50 + gap / 2 - 4}
            y={shape.eyes.y - 8.5}
          />
        </g>
      </g>
    </svg>
  );
}

/** A small green dot marks a bot that is working right now. */
export function BotAvatar({
  mark,
  size = 40,
  active = false,
  react = false,
}: {
  mark: Mark;
  size?: number;
  active?: boolean;
  react?: boolean;
}) {
  return (
    <span
      className="relative inline-flex shrink-0"
      style={{ width: size, height: size }}
    >
      <MarkGlyph mark={mark} react={react} size={size} />
      {active ? (
        <span
          className="border-sidebar bg-success absolute rounded-full border-2"
          style={{
            width: size * 0.3,
            height: size * 0.3,
            right: -1,
            bottom: -1,
          }}
        />
      ) : null}
    </span>
  );
}

/** Group chats show up to three members' marks clustered together. */
export function GroupAvatar({
  members,
  size = 40,
  active = false,
  react = false,
}: {
  members: { id: string; mark: Mark }[];
  size?: number;
  active?: boolean;
  /** Each member hops in turn. */
  react?: boolean;
}) {
  const small = size * 0.56;
  const spots = [
    { left: size * 0.34, top: 0 },
    { left: 0, top: size * 0.42 },
    { left: size * 0.46, top: size * 0.44 },
  ];
  return (
    <span
      className="relative inline-block shrink-0"
      style={{ width: size, height: size }}
    >
      {members.slice(0, 3).map((member, i) => (
        <span className="absolute" key={member.id} style={spots[i]}>
          <MarkGlyph
            delay={i * 0.07}
            mark={member.mark}
            react={react}
            size={small}
          />
        </span>
      ))}
      {active ? (
        <span
          className="border-sidebar bg-success absolute rounded-full border-2"
          style={{
            width: size * 0.3,
            height: size * 0.3,
            right: -1,
            bottom: -1,
          }}
        />
      ) : null}
    </span>
  );
}
