import { describe, expect, test } from "bun:test";
import { tool } from "ai";
import { z } from "zod";
import {
  cacheMarked,
  outgrown,
  runTool,
  transcript,
  transcriptBlocks,
} from "@/agent/engines/bridge";
import { noteLine, OLDER_LINE } from "@/agent/threads";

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
  const line = (id: string, role: "user" | "assistant", text: string) => ({
    id,
    role,
    text,
  });

  test("a turn with no history is just its note", () => {
    expect(transcript([], "Draft a skill")).toBe("Draft a skill");
  });

  test("lines are marked by who said them, the app's notes stay as they are, and the note comes last", () => {
    expect(
      transcript(
        [
          OLDER_LINE,
          line("a", "user", "Book a table"),
          noteLine(1, "[Now: 9:00]"),
          line("b", "assistant", "For how many?"),
          line("c", "user", "Two"),
        ],
        "[Now: 9:01]"
      )
    ).toBe(
      "[Older messages in this chat aren't shown here.]\n\nThem: Book a table\n\n[Now: 9:00]\n\nYou: For how many?\n\nThem: Two\n\n[Now: 9:01]"
    );
  });

  test("a turn carrying on a thread starts with the last turn's blocks, so Claude Code reads them from its cache", () => {
    const first = [line("a", "user", "Book a table")];
    const sent = transcriptBlocks(first, "[Now: 9:00]");
    const next = transcriptBlocks(
      [
        ...first,
        noteLine(1, "[Now: 9:00]"),
        line("b", "assistant", "For how many?"),
        line("c", "user", "Two"),
      ],
      "[Now: 9:01]"
    );
    expect(next.slice(0, sent.length)).toEqual(sent);
    expect(next.at(-1)).toEqual({ type: "text", text: "[Now: 9:01]" });
  });

  test("only the last block is marked for the cache, where the next turn carries on", () => {
    const marked = cacheMarked(
      transcriptBlocks([line("a", "user", "Book a table")], "[Now: 9:00]")
    );
    expect(marked).toEqual([
      { type: "text", text: "Them: Book a table" },
      {
        type: "text",
        text: "[Now: 9:00]",
        cache_control: { type: "ephemeral" },
      },
    ]);
    expect(cacheMarked([])).toEqual([]);
  });
});

describe("outgrown", () => {
  test("a small thread carries on; one far bigger than starting over doesn't", () => {
    expect(outgrown(15_000, 4000)).toBe(false);
    // 40,000 characters is about 10,000 tokens to start over with.
    expect(outgrown(25_000, 40_000)).toBe(false);
    expect(outgrown(31_000, 40_000)).toBe(true);
  });
});
