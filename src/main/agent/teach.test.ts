import { expect, test } from "bun:test";
import { parseSkillDraft } from "@/agent/teach";
import { stripOptionLetter } from "@/agent/tools";

test("parseSkillDraft reads the name / description / body format", () => {
  expect(
    parseSkillDraft(
      "Name: Export signups\nDescription: Weekly numbers.\n---\n1. Open the dashboard"
    )
  ).toEqual({
    name: "Export signups",
    description: "Weekly numbers.",
    body: "1. Open the dashboard",
  });
  expect(parseSkillDraft("just some text")).toBeNull();
});

test("stripOptionLetter removes letters models add to choice options", () => {
  expect(
    [
      "A) Higher protein",
      "b. Vegetarian",
      "(C) Budget",
      "D: Quick",
      "1) One",
      "Eggs",
    ].map(stripOptionLetter)
  ).toEqual(["Higher protein", "Vegetarian", "Budget", "Quick", "One", "Eggs"]);
});
