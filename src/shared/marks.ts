import type { Mark, MarkColor, MarkEyes, MarkShape } from "@/shared/types";
import { MARK_COLORS, MARK_EYES, MARK_SHAPES } from "@/shared/types";

// Picking a bot's look, and reading looks from places that may know more of
// them than this app does: a pack from a newer app, a mod, or data a newer
// version wrote before the app was downgraded.

export const MARK_COLOR_NAMES = Object.keys(MARK_COLORS) as MarkColor[];

/** Its eyes: unset is the slanted ones every mark started with. */
export const eyesOf = (mark: Mark): MarkEyes => mark.eyes ?? "slanted";

/** A look as it's stored: slanted eyes stay unset, so looks from before eyes read the same. */
export const markOf = ({ color, shape, eyes }: Mark): Mark =>
  eyes === undefined || eyes === "slanted"
    ? { color, shape }
    : { color, shape, eyes };

const lookKey = (mark: Mark) => `${mark.color}/${mark.shape}/${eyesOf(mark)}`;

export const sameLook = (a: Mark, b: Mark) => lookKey(a) === lookKey(b);

// The looks the first pack format (version 1) knew. Its readers refuse anything else.
const FIRST_COLORS: readonly string[] = [
  "black",
  "brown",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "gray",
];
const FIRST_SHAPES: readonly string[] = [
  "circle",
  "blob",
  "square",
  "pill",
  "triangle",
  "hexagon",
  "cloud",
  "drop",
];

/** Whether an app from before eyes and the fuller palette can draw this look. */
export const isFirstLook = (mark: Mark) =>
  FIRST_COLORS.includes(mark.color) &&
  FIRST_SHAPES.includes(mark.shape) &&
  eyesOf(mark) === "slanted";

/** A small, steady hash: the same name always lands on the same stand-in. */
const hash = (text: string) =>
  [...text].reduce(
    (sum, char) => (sum * 31 + (char.codePointAt(0) ?? 0)) % 2_147_483_647,
    7
  );

const knownOr = <T extends string>(options: readonly T[], value: unknown): T =>
  options.find((option) => option === value) ??
  (options[hash(String(value)) % options.length] as T);

/**
 * A look this app can draw. A color, shape or eyes it doesn't know (a newer
 * app's) becomes one it does, the same one every time, so the mark stays put
 * across reloads and two unknown looks rarely collapse into one.
 */
export const readMark = (raw: {
  color: string;
  shape: string;
  eyes?: string;
}): Mark =>
  markOf({
    color: knownOr(MARK_COLOR_NAMES, raw.color),
    shape: knownOr(MARK_SHAPES, raw.shape),
    eyes: raw.eyes === undefined ? undefined : knownOr(MARK_EYES, raw.eyes),
  });

const tally = <T>(values: readonly T[]) => {
  const counts = new Map<T, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return (value: T) => counts.get(value) ?? 0;
};

/** Lower is better, most important first. */
const better = (a: number[], b: number[]) => {
  for (const [i, value] of a.entries()) {
    const other = b[i] ?? 0;
    if (value !== other) {
      return value < other;
    }
  }
  return false;
};

/**
 * A look for a new bot that stands out from `team`. Color tells marks apart
 * best at a glance, so a color nobody has comes first, then a color and shape
 * nobody shares, then the least used shape and eyes. It's never a look someone
 * already has while one is free. Ties go to `random`, so new bots vary.
 * `shape` keeps the shape (a project's chief is always a drop).
 */
export function suggestMark(
  team: readonly Mark[],
  {
    shape,
    random = Math.random,
  }: { shape?: MarkShape; random?: () => number } = {}
): Mark {
  const looks = new Set(team.map(lookKey));
  const colorUse = tally(team.map((mark) => mark.color));
  const pairUse = tally(team.map((mark) => `${mark.color}/${mark.shape}`));
  const shapeUse = tally(team.map((mark) => mark.shape));
  const eyesUse = tally(team.map(eyesOf));

  let best: Mark[] = [];
  let bestScore: number[] = [];
  for (const color of MARK_COLOR_NAMES) {
    for (const candidateShape of shape ? [shape] : MARK_SHAPES) {
      for (const eyes of MARK_EYES) {
        const mark = markOf({ color, shape: candidateShape, eyes });
        const score = [
          looks.has(lookKey(mark)) ? 1 : 0,
          colorUse(color),
          pairUse(`${color}/${candidateShape}`),
          shapeUse(candidateShape),
          eyesUse(eyes),
        ];
        if (best.length === 0 || better(score, bestScore)) {
          best = [mark];
          bestScore = score;
        } else if (!better(bestScore, score)) {
          best.push(mark);
        }
      }
    }
  }
  // There's always at least one candidate; the fallback only satisfies the types.
  return (
    best[Math.floor(random() * best.length)] ??
    markOf({ color: "green", shape: shape ?? "circle" })
  );
}
