import { expect, test } from "bun:test";
import { matchBot } from "@/local-api/match";
import type { Bot, Project } from "@/shared/types";

const bot = (id: string, name: string, extra: Partial<Bot> = {}): Bot => ({
  id,
  name,
  role: "",
  instructions: "",
  mark: { color: "green", shape: "circle" },
  connectorIds: [],
  createdAt: 0,
  ...extra,
});
const qa = bot("qa", "QA");
const chief = bot("chief", "web Chief", { projectId: "p" });
const staff = bot("cos", "Chief of Staff");
const bots = [qa, chief, staff];
const projects: Project[] = [
  {
    id: "p",
    name: "web",
    repoPath: "/code/web",
    baseBranch: "main",
    chiefBotId: "chief",
    createdAt: 0,
  },
];

test("names match ignoring case and extra spaces", () => {
  expect(matchBot("qa", bots, projects)).toEqual({ bot: qa });
  expect(matchBot("  WEB   chief ", bots, projects)).toEqual({ bot: chief });
});

test("a project's name reaches its chief, and an id reaches its bot", () => {
  expect(matchBot("Web", bots, projects)).toEqual({ bot: chief });
  expect(matchBot("cos", bots, projects)).toEqual({ bot: staff });
});

test("a name typed without quotes gets a suggestion", () => {
  expect(matchBot("Chief", bots, projects)).toEqual({
    error:
      'There\'s no bot called "Chief". Did you mean "web Chief", "Chief of Staff"? Quote names that have spaces.',
  });
});

test("an unknown name lists the team", () => {
  expect(matchBot("Nobody", bots, projects)).toEqual({
    error:
      'There\'s no bot called "Nobody". Your bots: "QA", "web Chief", "Chief of Staff".',
  });
  expect(matchBot("QA", [], [])).toMatchObject({
    error: expect.stringContaining("no bots yet"),
  });
});

test("two bots with one name ask for an id", () => {
  expect(matchBot("qa", [bot("q1", "QA"), bot("q2", "qa")], [])).toEqual({
    error: '2 bots are called "QA". Use an id from `ngb bots --json` instead.',
  });
});
