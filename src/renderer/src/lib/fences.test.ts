import { describe, expect, test } from "bun:test";
import { splitFences } from "./fences";

const parts = (text: string) =>
  splitFences(text).map(({ code, text: body }) => ({ code, text: body }));

describe("splitFences", () => {
  test("plain text stays one segment", () => {
    expect(parts("Plan the week")).toEqual([
      { code: false, text: "Plan the week" },
    ]);
  });

  test("a question with piped output under it", () => {
    expect(
      parts("why does this fail?\n\n```\nFAIL sum.test.ts\n  Expected: 2\n```")
    ).toEqual([
      { code: false, text: "why does this fail?" },
      { code: true, text: "FAIL sum.test.ts\n  Expected: 2" },
    ]);
  });

  test("a longer fence holds shorter ones, and text after a block stays", () => {
    expect(parts("look:\n````md\n```\ninner\n```\n````\nthanks")).toEqual([
      { code: false, text: "look:" },
      { code: true, text: "```\ninner\n```" },
      { code: false, text: "thanks" },
    ]);
  });

  test("an unclosed fence runs to the end", () => {
    expect(parts("```\nhalf")).toEqual([{ code: true, text: "half" }]);
  });

  test("segments have distinct keys", () => {
    const keys = splitFences("a\n```\nb\n```\nc").map(({ at }) => at);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
