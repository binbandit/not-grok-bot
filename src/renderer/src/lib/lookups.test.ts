import { describe, expect, test } from "bun:test";
import { groupBy, indexById, stableMap } from "./lookups";

describe("indexById", () => {
  test("finds entries by id, the first one winning like find", () => {
    const index = indexById<{ id: string; n: number }>();
    const list = [
      { id: "a", n: 1 },
      { id: "b", n: 2 },
      { id: "a", n: 3 },
    ];
    expect(index(list).get("a")?.n).toBe(1);
    expect(index(list).get("b")?.n).toBe(2);
    expect(index(list).get("c")).toBeUndefined();
  });

  test("builds once per list and again for a new one", () => {
    const index = indexById<{ id: string }>();
    const list = [{ id: "a" }];
    expect(index(list)).toBe(index(list));
    const next = [{ id: "b" }];
    expect(index(next).get("b")).toBe(next[0]);
    expect(index(next).has("a")).toBe(false);
  });
});

describe("stableMap", () => {
  const names = () => stableMap((bot: { name: string }) => bot.name);

  test("keeps its result for a new list with the same values", () => {
    const map = names();
    const first = map([{ name: "Atlas" }, { name: "Nova" }]);
    expect(first).toEqual(["Atlas", "Nova"]);
    expect(map([{ name: "Atlas" }, { name: "Nova" }])).toBe(first);
  });

  test("changes when a value, or the count, does", () => {
    const map = names();
    const first = map([{ name: "Atlas" }]);
    const renamed = map([{ name: "Orion" }]);
    expect(renamed).not.toBe(first);
    expect(renamed).toEqual(["Orion"]);
    expect(map([{ name: "Orion" }, { name: "Vega" }])).toEqual([
      "Orion",
      "Vega",
    ]);
  });
});

describe("groupBy", () => {
  test("groups in order, leaves out entries without a key, and builds once per list", () => {
    const group = groupBy(
      (bot: { id: string; project?: string }) => bot.project
    );
    const list = [
      { id: "a", project: "p" },
      { id: "b" },
      { id: "c", project: "p" },
      { id: "d", project: "q" },
    ];
    expect(
      group(list)
        .get("p")
        ?.map(({ id }) => id)
    ).toEqual(["a", "c"]);
    expect(
      group(list)
        .get("q")
        ?.map(({ id }) => id)
    ).toEqual(["d"]);
    expect(group(list).size).toBe(2);
    expect(group(list).get("p")).toBe(group(list).get("p"));
  });
});
