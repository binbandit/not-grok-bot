import type { ReactNode } from "react";

// A bot's mark, drawn the way the app draws it: a colored shape with two eyes,
// on a 100×100 grid. A copy of src/renderer/src/components/mark.tsx and the
// looks in src/shared/types.ts (the docs can't import the app), without the
// hop and blink, so keep it in step when marks change.

/** In the look picker's order: around the color wheel, bright then deep. */
export const MARK_COLORS = {
  red: "#e5484d",
  orange: "#ef7a2c",
  amber: "#f2a93b",
  lime: "#8fbf3c",
  green: "#5bbd78",
  teal: "#4fb3a7",
  sky: "#3aa6e2",
  blue: "#4a7cf6",
  purple: "#8b5cf0",
  magenta: "#c04fd0",
  pink: "#e0559c",
  wine: "#91304a",
  brown: "#8e5f3f",
  tan: "#c29970",
  olive: "#888f3d",
  forest: "#31825a",
  navy: "#2c4a86",
  plum: "#66428a",
  slate: "#5c718a",
  gray: "#6e6e73",
  black: "#1c1c1e",
} as const;

export type MarkColor = keyof typeof MARK_COLORS;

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

/** In the look picker's order. */
const SHAPES = {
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
  capsule: {
    body: (fill) => (
      <rect fill={fill} height="90" rx="27" width="58" x="21" y="5" />
    ),
    eyes: { y: 40, gap: 16 },
  },
  triangle: {
    body: (fill) => rounded("50,16 88,82 12,82", fill, 16),
    eyes: { y: 60 },
  },
  diamond: {
    body: (fill) => rounded("50,12 88,50 50,88 12,50", fill, 14),
    eyes: { y: 50, gap: 16 },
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
  star: { body: (fill) => rounded(STAR, fill, 12), eyes: { y: 55, gap: 16 } },
  flower: {
    body: (fill) => (
      <g fill={fill}>
        {petals(5, 25, 21)}
        <circle cx="50" cy="50" r="28" />
      </g>
    ),
    eyes: { y: 49 },
  },
  burst: { body: (fill) => rounded(BURST, fill, 10), eyes: { y: 49 } },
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
} satisfies Record<string, ShapeDef>;

export type MarkShape = keyof typeof SHAPES;

const EYE = "#fff";

/** Where a mark's eyes go: their center line, how far apart, and the body's color. */
type EyeSpot = { y: number; gap: number; fill: string };

/** The same eye on both sides, `spread` further apart than the slanted ones. */
const pair =
  (draw: (x: number, y: number, fill: string) => ReactNode, spread = 0) =>
  ({ y, gap, fill }: EyeSpot) => (
    <>
      {draw(50 - gap / 2 - spread, y, fill)}
      {draw(50 + gap / 2 + spread, y, fill)}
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

/** In the look picker's order, with the names it shows. */
const EYES = {
  slanted: { name: "Slanted eyes", draw: pair(slant) },
  dots: {
    name: "Round eyes",
    draw: pair((x, y) => <circle cx={x} cy={y} r="6.2" />, 1),
  },
  wide: {
    name: "Wide eyes",
    draw: pair(
      (x, y, fill) => (
        <>
          <circle cx={x} cy={y} r="9" />
          <circle cx={x + 1} cy={y + 1.5} fill={fill} r="4.5" />
        </>
      ),
      2
    ),
  },
  glance: {
    name: "Side glance",
    draw: pair((x, y) => <ellipse cx={x - 6} cy={y - 1} rx="5" ry="7" />),
  },
  happy: { name: "Happy eyes", draw: pair((x, y) => arc(x, y, "up"), 1) },
  sleepy: { name: "Sleepy eyes", draw: pair((x, y) => arc(x, y, "down"), 1) },
  wink: {
    name: "Wink",
    draw: ({ y, gap }: EyeSpot) => (
      <>
        {slant(50 - gap / 2, y)}
        {arc(50 + gap / 2 + 1, y, "up")}
      </>
    ),
  },
  sparkle: { name: "Sparkly eyes", draw: pair(sparkle, 3) },
} satisfies Record<
  string,
  { name: string; draw: (spot: EyeSpot) => ReactNode }
>;

export type MarkEyes = keyof typeof EYES;

/** Unset eyes are the slanted ones every mark started with. */
export type Mark = { color: MarkColor; shape: MarkShape; eyes?: MarkEyes };

export function MarkGlyph({
  mark,
  size = 40,
  className,
}: {
  mark: Mark;
  size?: number;
  className?: string;
}) {
  const shape: ShapeDef = SHAPES[mark.shape];
  const fill = MARK_COLORS[mark.color];
  return (
    <svg
      aria-hidden
      className={className}
      // A black mark gets a faint rim in dark mode, as in the app, so it doesn't vanish.
      data-black={mark.color === "black" ? "" : undefined}
      height={size}
      viewBox="0 0 100 100"
      width={size}
    >
      {shape.body(fill)}
      <g fill={EYE}>
        {EYES[mark.eyes ?? "slanted"].draw({
          y: shape.eyes.y,
          gap: shape.eyes.gap ?? 17,
          fill,
        })}
      </g>
    </svg>
  );
}

const named = (name: string) =>
  `${name[0]?.toUpperCase() ?? ""}${name.slice(1)}`;

/** Every shape, color or eye style, labeled, on one bot's look: for the page about marks. */
export function MarkRow({ show }: { show: "shapes" | "colors" | "eyes" }) {
  const base: Mark = { color: "blue", shape: "blob" };
  const looks: { key: string; label: string; mark: Mark }[] =
    show === "shapes"
      ? (Object.keys(SHAPES) as MarkShape[]).map((shape) => ({
          key: shape,
          label: named(shape),
          mark: { ...base, shape },
        }))
      : show === "colors"
        ? (Object.keys(MARK_COLORS) as MarkColor[]).map((color) => ({
            key: color,
            label: named(color),
            mark: { ...base, color },
          }))
        : (Object.keys(EYES) as MarkEyes[]).map((eyes) => ({
            key: eyes,
            label: EYES[eyes].name,
            mark: { ...base, eyes },
          }));
  return (
    <div className="not-prose my-6 grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-x-2 gap-y-4">
      {looks.map(({ key, label, mark }) => (
        <figure className="flex flex-col items-center gap-1.5" key={key}>
          <MarkGlyph mark={mark} size={show === "colors" ? 36 : 44} />
          <figcaption className="text-fd-muted-foreground text-center text-xs">
            {label}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
