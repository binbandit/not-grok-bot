import { expect, test } from "bun:test";
import type { Skill } from "@/shared/types";
import { builtinSkills, mergeSkills } from "./builtin-skills";

const saved = (name: string): Skill => ({
  id: `skill:${name}`,
  name,
  description: "",
  body: "mine",
  createdAt: 1,
});

test("a built-in skill is offered only when its command is installed", () => {
  expect(builtinSkills(() => false)).toEqual([]);
  expect(
    builtinSkills((program) => program === "kt").map(({ name }) => name)
  ).toEqual(["Kite"]);
  expect(builtinSkills(() => true).map(({ name }) => name)).toEqual([
    "Kite",
    "Acre",
  ]);
});

test("on a name clash a saved skill wins, then one on this Mac, then a built-in one", () => {
  const host = [
    { name: "KITE", description: "from this Mac" },
    { name: "acre", description: "from this Mac" },
    { name: "review", description: "from this Mac" },
  ];
  const all = mergeSkills(
    [saved("kite"), saved("Expenses")],
    host,
    builtinSkills(() => true)
  );
  // The human's own come first, so the prompt's cap never cuts them for these.
  expect(all.map(({ name }) => name)).toEqual([
    "kite",
    "Expenses",
    "acre",
    "review",
  ]);
  expect(all.find(({ name }) => name === "kite")).toMatchObject({
    body: "mine",
  });
  expect(all.find(({ name }) => name === "acre")).toMatchObject({
    description: "from this Mac",
  });
});
