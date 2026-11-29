import { expect, test } from "bun:test";
import type { Skill } from "@/shared/types";
import { builtinSkills, withBuiltins } from "./builtin-skills";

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

test("a skill the human saved under the same name wins over the built-in one", () => {
  const all = withBuiltins(
    [saved("kite"), saved("Expenses")],
    builtinSkills(() => true)
  );
  expect(all.map(({ name }) => name)).toEqual(["Acre", "kite", "Expenses"]);
  expect(all.find(({ name }) => name === "kite")?.body).toBe("mine");
});
