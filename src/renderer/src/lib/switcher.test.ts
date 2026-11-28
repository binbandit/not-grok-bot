import { describe, expect, test } from "bun:test";
import { matchScore, rank } from "./switcher";

const titles = (entries: { title: string }[]) =>
  entries.map(({ title }) => title);

describe("rank", () => {
  const entries = [
    { title: "Atlas", keywords: "Reviews pull requests" },
    { title: "web Chief", keywords: "Chief web" },
    { title: "Models", keywords: "Settings Claude ChatGPT gateway usage" },
    { title: "New chat" },
    { title: "api Chief", keywords: "Chief api" },
  ];

  test("an empty query keeps everything in the order given", () => {
    expect(titles(rank(entries, "  "))).toEqual(titles(entries));
  });

  test("a title that starts with the query beats one that only contains it", () => {
    expect(titles(rank(entries, "chief"))).toEqual(["web Chief", "api Chief"]);
    expect(titles(rank(entries, "api"))).toEqual(["api Chief"]);
  });

  test("finds a setting by what's in it, and a bot by its job", () => {
    expect(titles(rank(entries, "chatgpt"))).toEqual(["Models"]);
    expect(titles(rank(entries, "pull"))).toEqual(["Atlas"]);
  });

  test("every word typed has to match", () => {
    expect(titles(rank(entries, "web chief"))).toEqual(["web Chief"]);
    expect(rank(entries, "web gateway")).toEqual([]);
  });

  test("skipped letters still find a title, below real matches", () => {
    expect(titles(rank(entries, "nwct"))).toEqual(["New chat"]);
    expect(matchScore({ title: "New chat" }, "nwct")).toBeLessThan(
      matchScore({ title: "New chat" }, "new")
    );
  });

  test("a single stray letter doesn't match everything", () => {
    expect(rank([{ title: "Atlas" }], "z")).toEqual([]);
  });
});
