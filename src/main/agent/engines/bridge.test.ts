import { describe, expect, test } from "bun:test";
import { tool } from "ai";
import { z } from "zod";
import { runTool, transcript } from "@/agent/engines/bridge";

const { signal } = new AbortController();

describe("runTool", () => {
  test("a tool called after Stop doesn't run", async () => {
    let ran = false;
    const command = tool({
      inputSchema: z.object({}),
      execute: () => {
        ran = true;
        return "done";
      },
    });
    const outcome = await runTool(command, {}, "call-0", AbortSignal.abort());
    expect(outcome.isError).toBe(true);
    expect(ran).toBe(false);
  });

  test("validates input, then renders text, JSON and images", async () => {
    const screenshot = tool({
      description: "Look at the screen",
      inputSchema: z.object({ zoom: z.number().default(1) }),
      execute: ({ zoom }) => `jpeg-at-${zoom}`,
      toModelOutput: ({ output }) => ({
        type: "content",
        value: [
          { type: "text", text: "Here's the screen" },
          {
            type: "file",
            mediaType: "image/jpeg",
            data: { type: "data", data: output },
          },
        ],
      }),
    });
    expect(await runTool(screenshot, {}, "call-1", signal)).toEqual({
      parts: [
        { type: "text", text: "Here's the screen" },
        { type: "image", mediaType: "image/jpeg", base64: "jpeg-at-1" },
      ],
      isError: false,
    });

    const lookup = tool({
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => ({ id, found: true }),
    });
    expect(await runTool(lookup, { id: "a" }, "call-2", signal)).toEqual({
      parts: [{ type: "text", text: '{"id":"a","found":true}' }],
      isError: false,
    });
  });

  test("bad input and thrown errors come back as tool errors, not crashes", async () => {
    const strict = tool({
      inputSchema: z.object({ path: z.string() }),
      execute: (): string => {
        throw new Error("Disk on fire");
      },
    });
    const invalid = await runTool(strict, { path: 3 }, "call-3", signal);
    expect(invalid.isError).toBe(true);
    const thrown = await runTool(strict, { path: "a.txt" }, "call-4", signal);
    expect(thrown).toEqual({
      parts: [{ type: "text", text: "Disk on fire" }],
      isError: true,
    });
  });
});

describe("transcript", () => {
  test("a lone message is sent as it is", () => {
    expect(transcript([{ role: "user", content: "Hi" }])).toBe("Hi");
  });

  test("earlier lines are marked by who said them, and the latest comes last", () => {
    expect(
      transcript([
        { role: "user", content: "Book a table" },
        { role: "assistant", content: "For how many?" },
        { role: "user", content: "Two" },
      ])
    ).toBe(
      'The conversation so far, oldest first. Lines marked "You" are what you said.\n\nThem: Book a table\n\nYou: For how many?\n\nLatest:\nTwo'
    );
  });
});
