import { describe, expect, test } from "bun:test";
import { MAX_MESSAGE_CHARS } from "@/shared/local-api";
import { cleanOutput, composeMessage, keepEnd, readsStdin } from "./message";

const ESC = String.fromCharCode(27);

describe("composeMessage", () => {
  test("words alone, or piped text alone, are the message", () => {
    expect(composeMessage(["deploy", "the", "beta"], null)).toBe(
      "deploy the beta"
    );
    expect(composeMessage([], "#12 Fix login\n#13 Dark mode\n")).toBe(
      "#12 Fix login\n#13 Dark mode"
    );
  });

  test("piped output goes under the question as a code block", () => {
    expect(composeMessage(["why does this fail?"], "FAIL a.test.ts\n")).toBe(
      "why does this fail?\n\n```\nFAIL a.test.ts\n```"
    );
  });

  test("a fence inside the output can't end the block early", () => {
    expect(composeMessage(["look"], "```js\nx\n```")).toBe(
      "look\n\n````\n```js\nx\n```\n````"
    );
  });

  test("nothing to say gives an empty message", () => {
    expect(composeMessage([], "  \n")).toBe("");
  });

  test("huge output keeps its end and still fits", () => {
    const log = `${"noise\n".repeat(40_000)}FAIL: expected 2`;
    const message = composeMessage(["why?"], log);
    expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
    expect(message).toContain("earlier characters cut]");
    expect(message).toEndWith("FAIL: expected 2\n```");
  });
});

test("cleanOutput drops colors and keeps each line's last redraw", () => {
  expect(
    cleanOutput(
      `${ESC}[31mFAIL${ESC}[39m\r\n 10%\r 50%\r100%\n${ESC}]8;;https://x${ESC}\\link${ESC}]8;;${ESC}\\`
    )
  ).toBe("FAIL\n100%\nlink");
});

test("keepEnd cuts at a line break", () => {
  expect(keepEnd("one\ntwo\nthree", 9)).toBe(
    "[8 earlier characters cut]\nthree"
  );
  expect(keepEnd("short", 9)).toBe("short");
});

test("readsStdin never waits on a socket when there's already a message", () => {
  expect(readsStdin("pipe", true)).toBe(true);
  expect(readsStdin("file", false)).toBe(true);
  expect(readsStdin("socket", false)).toBe(true);
  expect(readsStdin("socket", true)).toBe(false);
  expect(readsStdin("terminal", false)).toBe(false);
  expect(readsStdin("other", false)).toBe(false);
});
