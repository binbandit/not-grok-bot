import { describe, expect, test } from "bun:test";
import { clipMiddle, readLines } from "@/agent/tools";

describe("clipMiddle", () => {
  test("keeps short output as it is", () => {
    expect(clipMiddle("ok", 10)).toBe("ok");
  });

  test("keeps the start and most of the end, where test failures are", () => {
    const output = `${"start ".repeat(100)}${"x".repeat(5000)}FAIL login.test.ts`;
    const clipped = clipMiddle(output, 400);
    expect(clipped.startsWith("start start")).toBe(true);
    expect(clipped.endsWith("FAIL login.test.ts")).toBe(true);
    expect(clipped).toContain("characters cut from the middle");
    expect(clipped.length).toBeLessThan(500);
  });
});

describe("readLines", () => {
  const file = ["one", "two", "three", "four"].join("\n");

  test("reads whole lines up to the limit and says where it stopped", () => {
    expect(readLines(file, 1, 9)).toEqual({
      text: "one\ntwo",
      first: 1,
      last: 2,
      total: 4,
    });
    expect(readLines(file, 3, 100)).toEqual({
      text: "three\nfour",
      first: 3,
      last: 4,
      total: 4,
    });
  });

  test("a line longer than the limit is cut, so reading still moves on", () => {
    const part = readLines(`${"a".repeat(50)}\nb`, 1, 10);
    expect(part).toMatchObject({ first: 1, last: 1, total: 2 });
    expect(part.text).toBe(`${"a".repeat(10)}…`);
  });
});
