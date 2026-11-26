import { expect, test } from "bun:test";
import { describeBacklogItem, parseBacklog } from "@/backlog";

test("a pasted list becomes one task per item, skipping its heading", () => {
  expect(
    parseBacklog(`Can you work through these?
- Fix the login redirect
* Add tests for the parser
  They keep breaking on empty input.
1. Bump the lockfile
2) [ ] Write the migration guide
- [x] Fix the login redirect`)
  ).toEqual([
    { title: "Fix the login redirect" },
    {
      title: "Add tests for the parser",
      body: "They keep breaking on empty input.",
    },
    { title: "Bump the lockfile" },
    { title: "Write the migration guide" },
  ]);
});

test("plain lines are tasks when nothing is marked as a list", () => {
  expect(parseBacklog("Fix the login redirect\n\nAdd a dark mode\n")).toEqual([
    { title: "Fix the login redirect" },
    { title: "Add a dark mode" },
  ]);
});

test("gh issue list output, piped or from a terminal, keeps the issue numbers", () => {
  const piped =
    "123\tOPEN\tFix the login redirect\tbug, auth\t2026-11-20T10:00:00Z\n124\tOPEN\tAdd dark mode\t\t2026-11-21T10:00:00Z";
  expect(parseBacklog(piped)).toEqual([
    { title: "Fix the login redirect", issue: 123 },
    { title: "Add dark mode", issue: 124 },
  ]);
  const terminal = `
Showing 2 of 31 open issues in acme/app

ID    TITLE                    LABELS     UPDATED
#123  Fix the login redirect   bug, auth  about 1 day ago
#124  Add dark mode                       about 2 days ago
`;
  expect(parseBacklog(terminal)).toEqual([
    { title: "Fix the login redirect", issue: 123 },
    { title: "Add dark mode", issue: 124 },
  ]);
});

test("issue links and numbered references are read, and repeats dropped", () => {
  expect(
    parseBacklog(`- https://github.com/acme/app/issues/12
- #13: Speed up the build
- Speed up the build again https://github.com/acme/app/issues/13
- https://github.com/acme/app/issues/14 Flaky upload test`)
  ).toEqual([
    {
      title: "Issue #12",
      issue: 12,
      url: "https://github.com/acme/app/issues/12",
    },
    { title: "Speed up the build", issue: 13 },
    {
      title: "Flaky upload test",
      issue: 14,
      url: "https://github.com/acme/app/issues/14",
    },
  ]);
});

test("JSON from gh issue list --json comes through with bodies", () => {
  const json = JSON.stringify([
    {
      number: 7,
      title: "Crash on empty file",
      body: "Steps: open an empty file.",
      url: "https://github.com/acme/app/issues/7",
    },
    { number: 8, title: "  ", body: "" },
    "Write the changelog",
  ]);
  expect(parseBacklog(json)).toEqual([
    {
      title: "Crash on empty file",
      issue: 7,
      url: "https://github.com/acme/app/issues/7",
      body: "Steps: open an empty file.",
    },
    { title: "Write the changelog" },
  ]);
});

test("a task bot gets the item, its detail, the issue to close and the shared context", () => {
  expect(
    describeBacklogItem(
      { title: "Fix the login redirect", issue: 123, body: "Only on Safari." },
      "Keep changes small."
    )
  ).toBe(
    'Fix the login redirect\n\nOnly on Safari.\n\nThis is issue #123. Read it first with `gh issue view 123`, and put "Fixes #123" in your pull request.\n\nKeep changes small.'
  );
});

test("titles lose em dashes and empty parts on the way in", () => {
  expect(
    parseBacklog(
      "- #3 Add slugify \u2014\n- #4 Add clamp \u2014 keep it pure \u2014"
    ).map((item) => item.title)
  ).toEqual(["Add slugify", "Add clamp - keep it pure"]);
});
