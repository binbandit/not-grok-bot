import { describe, expect, test } from "bun:test";
import { diffLines } from "@/mods/diff";

const texts = (before: string | null, after: string) =>
  diffLines(before, after).lines.map((line) => line.text);

describe("diffLines", () => {
  test("a new file is all added", () => {
    expect(diffLines(null, "a\nb\n")).toEqual({
      lines: [
        { kind: "add", text: "+a" },
        { kind: "add", text: "+b" },
      ],
      added: 2,
      removed: 0,
    });
  });

  test("a changed line shows with a few lines of context around it", () => {
    const before = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
    const after = "1\n2\n3\n4\nfive\n6\n7\n8\n9\n";
    expect(texts(before, after)).toEqual([
      "@@ -2,7 +2,7 @@",
      " 2",
      " 3",
      " 4",
      "-5",
      "+five",
      " 6",
      " 7",
      " 8",
    ]);
  });

  test("changes far apart get their own hunks; close ones share one", () => {
    const lines = Array.from({ length: 30 }, (_, i) => String(i + 1));
    const after = [...lines];
    after[1] = "two";
    after[4] = "five";
    after[25] = "twenty-six";
    const hunks = texts(
      `${lines.join("\n")}\n`,
      `${after.join("\n")}\n`
    ).filter((text) => text.startsWith("@@"));
    expect(hunks).toEqual(["@@ -1,8 +1,8 @@", "@@ -23,7 +23,7 @@"]);
  });

  test("an insertion in the middle keeps the lines around it as context", () => {
    const { lines, added, removed } = diffLines("a\nb\nc\n", "a\nb\nnew\nc\n");
    expect({ added, removed }).toEqual({ added: 1, removed: 0 });
    expect(lines.map((line) => line.text)).toEqual([
      "@@ -1,3 +1,4 @@",
      " a",
      " b",
      "+new",
      " c",
    ]);
  });

  test("the same text has no hunks", () => {
    expect(diffLines("same\n", "same\n").lines).toEqual([]);
  });
});
