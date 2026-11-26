import { describe, expect, test } from "bun:test";
import { parseArgs, parseDuration, sourceOf } from "./args";

describe("parseArgs", () => {
  test("ask takes a bot, the words of a message, and flags anywhere", () => {
    expect(
      parseArgs([
        "ask",
        "web Chief",
        "why",
        "--timeout",
        "10m",
        "is",
        "it",
        "red?",
      ])
    ).toEqual({
      command: "ask",
      bot: "web Chief",
      words: ["why", "is", "it", "red?"],
      from: null,
      timeoutMs: 600_000,
      json: false,
    });
  });

  test("a message can be left out, to come from stdin", () => {
    expect(parseArgs(["tell", "QA", "--from=nightly build", "--json"])).toEqual(
      {
        command: "tell",
        bot: "QA",
        words: [],
        from: "nightly build",
        json: true,
      }
    );
  });

  test("-- ends the flags, for messages that start with a dash", () => {
    expect(parseArgs(["tell", "QA", "--", "--json", "-n"])).toMatchObject({
      words: ["--json", "-n"],
      json: false,
    });
  });

  test("chat counts messages with -n", () => {
    expect(parseArgs(["chat", "QA", "-n", "5"])).toEqual({
      command: "chat",
      bot: "QA",
      limit: 5,
      json: false,
    });
    expect(parseArgs(["chat", "QA"])).toMatchObject({ limit: 20 });
  });

  test("help and version, however they're asked for", () => {
    expect(parseArgs([])).toEqual({ command: "help" });
    expect(parseArgs(["ask", "QA", "-h"])).toEqual({ command: "help" });
    expect(parseArgs(["--version"])).toEqual({ command: "version" });
  });

  test("mistakes say what's wrong", () => {
    expect(parseArgs(["asks", "QA"])).toEqual({
      error: 'ngb doesn\'t know "asks". See ngb help.',
    });
    expect(parseArgs(["ask"])).toEqual({
      error: "Say which bot: ngb ask <bot> [message].",
    });
    expect(parseArgs(["bots", "--timeout", "1m"])).toEqual({
      error: "ngb bots doesn't take --timeout. See ngb help.",
    });
    expect(parseArgs(["ask", "QA", "hi", "--timeout"])).toEqual({
      error: "--timeout needs a value. See ngb help.",
    });
    expect(parseArgs(["ask", "QA", "--timeout", "soon"])).toMatchObject({
      error: expect.stringContaining('not "soon"'),
    });
    expect(parseArgs(["chat", "QA", "-n", "0"])).toMatchObject({
      error: "--limit takes a whole number from 1 to 500.",
    });
    expect(parseArgs(["chat", "Chief", "of", "Staff"])).toMatchObject({
      error: expect.stringContaining("Quote names that have spaces"),
    });
  });
});

test("parseDuration reads seconds by default", () => {
  expect(parseDuration("90")).toBe(90_000);
  expect(parseDuration("1.5h")).toBe(5_400_000);
  expect(parseDuration("250ms")).toBe(250);
  expect(parseDuration("0")).toBeNull();
  expect(parseDuration("10 minutes")).toBeNull();
});

test("sourceOf prefers --from, then NGB_FROM, then the CI it runs in", () => {
  expect(sourceOf("deploy", { NGB_FROM: "x" })).toBe("deploy");
  expect(sourceOf(null, { NGB_FROM: " cron " })).toBe("cron");
  expect(sourceOf(null, { GITHUB_ACTIONS: "true", CI: "true" })).toBe(
    "GitHub Actions"
  );
  expect(sourceOf(null, { CI: "1" })).toBe("CI");
  expect(sourceOf(null, { CI: "false" })).toBe("the terminal");
});
