import { expect, test } from "bun:test";
import {
  eyesOf,
  isFirstLook,
  MARK_COLOR_NAMES,
  markOf,
  readMark,
  sameLook,
  suggestMark,
} from "@/shared/marks";
import type { Mark } from "@/shared/types";
import { MARK_EYES, MARK_SHAPES } from "@/shared/types";

/** A steady stand-in for Math.random, so a test's picks repeat. */
const steady = (seed: number) => {
  let value = seed;
  return () => {
    value = (value * 16_807) % 2_147_483_647;
    return value / 2_147_483_647;
  };
};

test("there are well over a thousand looks", () => {
  expect(
    MARK_COLOR_NAMES.length * MARK_SHAPES.length * MARK_EYES.length
  ).toBeGreaterThan(2000);
});

test("a new bot gets a color nobody on the team has while one is left", () => {
  const team = MARK_COLOR_NAMES.slice(1).map(
    (color): Mark => ({ color, shape: "circle" })
  );
  for (const seed of [1, 2, 3]) {
    expect(suggestMark(team, { random: steady(seed) }).color).toBe(
      MARK_COLOR_NAMES[0] ?? "red"
    );
  }
});

test("past that, it shares no color and shape, and the shape and eyes are the least used", () => {
  const team = MARK_COLOR_NAMES.map(
    (color): Mark => ({ color, shape: "circle" })
  );
  const picked = suggestMark(team, { random: steady(4) });
  expect(picked.shape).not.toBe("circle");
  expect(eyesOf(picked)).not.toBe("slanted");
});

test("it never repeats a look while one is free, even with the shape fixed", () => {
  // Every drop but one is taken.
  const team = MARK_COLOR_NAMES.flatMap((color) =>
    MARK_EYES.map((eyes) => markOf({ color, shape: "drop", eyes }))
  );
  const [free, ...taken] = team;
  const picked = suggestMark(taken, { shape: "drop", random: steady(5) });
  expect(free && sameLook(picked, free)).toBe(true);
});

test("new bots vary, and slanted eyes stay unset as stored", () => {
  const looks = new Set(
    [0, 0.2, 0.4, 0.6, 0.8, 0.99].map((roll) =>
      JSON.stringify(suggestMark([], { random: () => roll }))
    )
  );
  expect(looks.size).toBeGreaterThan(3);
  expect(markOf({ color: "red", shape: "star", eyes: "slanted" })).toEqual({
    color: "red",
    shape: "star",
  });
  expect(
    sameLook(
      { color: "red", shape: "star", eyes: "slanted" },
      { color: "red", shape: "star" }
    )
  ).toBe(true);
});

test("looks this app knows read as they are", () => {
  expect(readMark({ color: "amber", shape: "hexagon" })).toEqual({
    color: "amber",
    shape: "hexagon",
  });
  expect(readMark({ color: "navy", shape: "mochi", eyes: "wink" })).toEqual({
    color: "navy",
    shape: "mochi",
    eyes: "wink",
  });
});

test("a newer app's looks become known ones, the same each time, and don't all collapse into one", () => {
  const newer = { color: "mint", shape: "rocket", eyes: "laser" };
  const read = readMark(newer);
  expect(MARK_COLOR_NAMES).toContain(read.color);
  expect(MARK_SHAPES).toContain(read.shape);
  expect(MARK_EYES).toContain(eyesOf(read));
  expect(readMark(newer)).toEqual(read);
  const colors = new Set(
    ["mint", "coral", "lavender", "gold", "cream", "ruby"].map(
      (color) => readMark({ color, shape: "circle" }).color
    )
  );
  expect(colors.size).toBeGreaterThan(2);
});

test("only the first 11 colors and 8 shapes with slanted eyes are first looks", () => {
  expect(isFirstLook({ color: "gray", shape: "drop" })).toBe(true);
  expect(isFirstLook({ color: "navy", shape: "drop" })).toBe(false);
  expect(isFirstLook({ color: "gray", shape: "heart" })).toBe(false);
  expect(isFirstLook({ color: "gray", shape: "drop", eyes: "dots" })).toBe(
    false
  );
});
