import type { ReactNode } from "react";

// A bot's mark, drawn the way the app draws it (src/renderer/src/components/mark.tsx):
// a colored shape with two eyes, on a 100×100 grid.

export const MARK_COLORS = {
  black: "#1c1c1e",
  brown: "#8e5f3f",
  red: "#e5484d",
  orange: "#ef7a2c",
  amber: "#f2a93b",
  green: "#5bbd78",
  teal: "#4fb3a7",
  blue: "#4a7cf6",
  purple: "#8b5cf0",
  pink: "#e0559c",
  gray: "#6e6e73",
} as const;

export type MarkColor = keyof typeof MARK_COLORS;

const rounded = (points: string, fill: string, radius: number) => (
  <polygon fill={fill} points={points} stroke={fill} strokeLinejoin="round" strokeWidth={radius} />
);

const SHAPES = {
  circle: { body: (fill: string) => <circle cx="50" cy="50" fill={fill} r="45" />, eyes: { y: 46 } },
  blob: {
    body: (fill: string) => (
      <path d="M53 6c25 1 42 19 41 45-1 27-21 44-47 43C22 93 5 75 6 49 7 24 27 5 53 6Z" fill={fill} />
    ),
    eyes: { y: 46 },
  },
  square: {
    body: (fill: string) => <rect fill={fill} height="86" rx="27" width="86" x="7" y="7" />,
    eyes: { y: 47 },
  },
  pill: {
    body: (fill: string) => <rect fill={fill} height="54" rx="27" width="94" x="3" y="23" />,
    eyes: { y: 50, gap: 20 },
  },
  triangle: { body: (fill: string) => rounded("50,16 88,82 12,82", fill, 16), eyes: { y: 60 } },
  hexagon: { body: (fill: string) => rounded("50,10 86,31 86,69 50,90 14,69 14,31", fill, 10), eyes: { y: 49 } },
  cloud: {
    body: (fill: string) => (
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
    body: (fill: string) => (
      <path d="M50 5C57 20 86 40 86 63c0 19-16 32-36 32S14 82 14 63C14 40 43 20 50 5Z" fill={fill} />
    ),
    eyes: { y: 64 },
  },
} satisfies Record<string, { body: (fill: string) => ReactNode; eyes: { y: number; gap?: number } }>;

export type MarkShape = keyof typeof SHAPES;
export type Mark = { color: MarkColor; shape: MarkShape };

export function MarkGlyph({ mark, size = 40, className }: { mark: Mark; size?: number; className?: string }) {
  const shape: { body: (fill: string) => ReactNode; eyes: { y: number; gap?: number } } = SHAPES[mark.shape];
  const gap = shape.eyes.gap ?? 17;
  const eye = (x: number) => (
    <rect
      height="17"
      rx="4"
      transform={`rotate(14 ${x} ${shape.eyes.y})`}
      width="8"
      x={x - 4}
      y={shape.eyes.y - 8.5}
    />
  );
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
      {shape.body(MARK_COLORS[mark.color])}
      <g fill="#fff">
        {eye(50 - gap / 2)}
        {eye(50 + gap / 2)}
      </g>
    </svg>
  );
}

/** Every shape, or every color, in a row: for the pages about marks. */
export function MarkRow({ show }: { show: "shapes" | "colors" }) {
  const marks: Mark[] =
    show === "shapes"
      ? (Object.keys(SHAPES) as MarkShape[]).map((shape, i) => ({
          shape,
          color: (["blue", "orange", "teal", "purple", "pink", "green", "amber", "red"] as const)[i] ?? "blue",
        }))
      : (Object.keys(MARK_COLORS) as MarkColor[]).map((color) => ({ color, shape: "blob" }));
  return (
    <div className="not-prose my-6 flex flex-wrap gap-4">
      {marks.map((mark) => (
        <figure className="flex w-16 flex-col items-center gap-1.5" key={`${mark.shape}-${mark.color}`}>
          <MarkGlyph mark={mark} size={44} />
          <figcaption className="text-fd-muted-foreground text-xs">
            {show === "shapes" ? mark.shape : mark.color}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
