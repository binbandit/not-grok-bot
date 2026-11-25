import { describe, expect, test } from "bun:test";
import { findMentions, splitMentions } from "@/shared/mentions";

const bots = [
  { id: "cos", name: "Chief of Staff" },
  { id: "chief", name: "Chief" },
  { id: "design", name: "Design" },
];

describe("findMentions", () => {
  test("finds multi-word names and returns them in order of appearance", () => {
    expect(
      findMentions("@Design can you sync with @Chief of Staff?", bots).map(
        (bot) => bot.id
      )
    ).toEqual(["design", "cos"]);
  });

  test("prefers the longer name when one name is a prefix of another", () => {
    expect(
      findMentions("@Chief of Staff record this routine", bots).map(
        (bot) => bot.id
      )
    ).toEqual(["cos"]);
    expect(
      findMentions("ask @chief about it", bots).map((bot) => bot.id)
    ).toEqual(["chief"]);
  });

  test("needs a word boundary after the name", () => {
    expect(
      findMentions("email @Designers and @Design", bots).map((bot) => bot.id)
    ).toEqual(["design"]);
    expect(findMentions("no mentions here", bots)).toEqual([]);
  });
});

test("splitMentions marks mention segments for rendering", () => {
  expect(
    splitMentions("hey @Design, ping @Chief of Staff", [
      "Design",
      "Chief of Staff",
    ])
  ).toEqual([
    { text: "hey ", mention: false, at: 0 },
    { text: "@Design", mention: true, at: 4 },
    { text: ", ping ", mention: false, at: 11 },
    { text: "@Chief of Staff", mention: true, at: 18 },
  ]);
});
