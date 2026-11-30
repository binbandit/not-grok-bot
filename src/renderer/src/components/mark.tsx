import type { ReactNode } from "react";
import { cx } from "@/components/ui";
import { eyesOf, readMark } from "@/shared/marks";
import type { Mark, MarkEyes, MarkShape } from "@/shared/types";
import { MARK_COLORS } from "@/shared/types";

// A bot's mark: a colored shape with two eyes. Drawn on a 100×100 grid.
// Marks come alive a little: one hops and blinks when its chat opens (`react`),
// and its eyes glance up when the pointer is over a `mark-host` (styles.css).
// scripts/mark-sheet.tsx draws every shape, color and eyes for a close look.

type ShapeDef = {
  body: (fill: string) => ReactNode;
  /** Where its eyes look right: the line through their middles, and how far apart (17 if unset). */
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

/** A star's corners: `tips` points at `outer`, dips at `inner`, the first tip straight up. */
const starPoints = (
  tips: number,
  outer: number,
  inner: number,
  center: { x: number; y: number }
) =>
  Array.from({ length: tips * 2 }, (_, i) => {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = (Math.PI * i) / tips - Math.PI / 2;
    return `${(center.x + radius * Math.cos(angle)).toFixed(2)},${(center.y + radius * Math.sin(angle)).toFixed(2)}`;
  }).join(" ");

const STAR = starPoints(5, 41, 24, { x: 50, y: 54 });
const BURST = starPoints(10, 43, 34, { x: 50, y: 50 });

/** `count` round petals `distance` out from the middle, the first straight up. */
const petals = (count: number, distance: number, radius: number) =>
  Array.from({ length: count }, (_, i) => {
    const angle = (2 * Math.PI * i) / count - Math.PI / 2;
    return {
      x: 50 + distance * Math.cos(angle),
      y: 50 + distance * Math.sin(angle),
    };
  }).map(({ x, y }) => <circle cx={x} cy={y} key={`${x},${y}`} r={radius} />);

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
  heart: {
    body: (fill) => (
      <path
        d="M50 88C44 84 8 64 8 36 8 20 20 10 33 10c8 0 14 4 17 10 3-6 9-10 17-10 13 0 25 10 25 26 0 28-36 48-42 52Z"
        fill={fill}
        stroke={fill}
        strokeLinejoin="round"
        strokeWidth="6"
      />
    ),
    eyes: { y: 44, gap: 18 },
  },
  star: {
    body: (fill) => rounded(STAR, fill, 12),
    eyes: { y: 55, gap: 16 },
  },
  diamond: {
    body: (fill) => rounded("50,12 88,50 50,88 12,50", fill, 14),
    eyes: { y: 50, gap: 16 },
  },
  flower: {
    body: (fill) => (
      <g fill={fill}>
        {petals(5, 25, 21)}
        <circle cx="50" cy="50" r="28" />
      </g>
    ),
    eyes: { y: 49 },
  },
  mochi: {
    body: (fill) => (
      <path
        d="M6 72C6 42 25 18 50 18s44 24 44 54c0 10-7 16-16 16H22C13 88 6 82 6 72Z"
        fill={fill}
      />
    ),
    eyes: { y: 58 },
  },
  bear: {
    body: (fill) => (
      <g fill={fill}>
        <circle cx="23" cy="25" r="14" />
        <circle cx="77" cy="25" r="14" />
        <circle cx="50" cy="56" r="38" />
      </g>
    ),
    eyes: { y: 54, gap: 18 },
  },
  burst: {
    body: (fill) => rounded(BURST, fill, 10),
    eyes: { y: 49 },
  },
  capsule: {
    body: (fill) => (
      <rect fill={fill} height="90" rx="27" width="58" x="21" y="5" />
    ),
    eyes: { y: 40, gap: 16 },
  },
};

/** Where a mark's eyes go: their center line, how far apart, and the body's color. */
type EyeSpot = { y: number; gap: number; fill: string };

const EYE = "#fff";

/** An eye that blinks when its mark reacts (styles.css). */
const Eye = ({ children }: { children: ReactNode }) => (
  <g className="mark-eye">{children}</g>
);

/** The same eye on both sides, `spread` further apart than the slanted ones. */
const pair =
  (draw: (x: number, y: number, fill: string) => ReactNode, spread = 0) =>
  ({ y, gap, fill }: EyeSpot) => (
    <>
      <Eye>{draw(50 - gap / 2 - spread, y, fill)}</Eye>
      <Eye>{draw(50 + gap / 2 + spread, y, fill)}</Eye>
    </>
  );

const slant = (x: number, y: number) => (
  <rect
    height="17"
    rx="4"
    transform={`rotate(14 ${x} ${y})`}
    width="8"
    x={x - 4}
    y={y - 8.5}
  />
);

/** A closed eye: bowed up it smiles, bowed down it dozes. */
const arc = (x: number, y: number, bow: "up" | "down") => (
  <path
    d={
      bow === "up"
        ? `M${x - 6} ${y + 2}a6.5 6.5 0 0 1 12 0`
        : `M${x - 6} ${y - 2}a6.5 6.5 0 0 0 12 0`
    }
    fill="none"
    stroke={EYE}
    strokeLinecap="round"
    strokeWidth="5.5"
  />
);

/** A four-pointed twinkle, its sides pinched in. */
const sparkle = (x: number, y: number) => {
  const r = 8.5;
  const k = 2;
  return (
    <path
      d={`M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z`}
    />
  );
};

const EYES: Record<MarkEyes, (spot: EyeSpot) => ReactNode> = {
  slanted: pair(slant),
  dots: pair((x, y) => <circle cx={x} cy={y} r="6.2" />, 1),
  happy: pair((x, y) => arc(x, y, "up"), 1),
  // Only the open eye blinks, so reacting is a wink.
  wink: ({ y, gap }) => (
    <>
      <Eye>{slant(50 - gap / 2, y)}</Eye>
      {arc(50 + gap / 2 + 1, y, "up")}
    </>
  ),
  glance: pair((x, y) => <ellipse cx={x - 6} cy={y - 1} rx="5" ry="7" />),
  sleepy: pair((x, y) => arc(x, y, "down"), 1),
  sparkle: pair(sparkle, 3),
  wide: pair(
    (x, y, fill) => (
      <>
        <circle cx={x} cy={y} r="9" />
        <circle cx={x + 1} cy={y + 1.5} fill={fill} r="4.5" />
      </>
    ),
    2
  ),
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
  /** Hop and blink (or twinkle, or wink). Plays when this turns on, or on mount while on. */
  react?: boolean;
  /** Seconds before reacting, to stagger a group's marks. */
  delay?: number;
}) {
  // Mods and a newer app's data can name looks this version doesn't have.
  const look = readMark(mark);
  const shape = SHAPES[look.shape];
  const fill = MARK_COLORS[look.color];
  const eyes = eyesOf(look);
  return (
    <svg
      aria-hidden
      className={cx(
        look.color === "black" && "mark-black",
        react && "mark-react",
        className
      )}
      height={size}
      style={delay ? { ["--mark-delay" as string]: `${delay}s` } : undefined}
      viewBox="0 0 100 100"
      width={size}
    >
      {shape.body(fill)}
      <g className="mark-gaze">
        <g className="mark-eyes" data-eyes={eyes} fill={EYE}>
          {EYES[eyes]({ y: shape.eyes.y, gap: shape.eyes.gap ?? 17, fill })}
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
