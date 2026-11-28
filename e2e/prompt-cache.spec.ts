import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// Providers cache a prompt by its exact start, so each turn's prompt should
// start with the last one's: the system prompt stays put as the clock moves
// on, and the chat only adds on at the end. Codex and Copilot keep a thread
// per chat and get only what's new, until the chat no longer lines up.

const NOW_NOTE = /\[Now: [^\]]+\]$/u;

/** Moves the main process's clock on, as between turns a human writes minutes apart. Date.now (timers) is left alone. */
function moveClockOn(app: ElectronApplication, minutes: number) {
  return app.evaluate((_, ms) => {
    const clock = globalThis as typeof globalThis & {
      RealDate?: DateConstructor;
      offset?: number;
    };
    clock.RealDate ??= Date;
    const Real = clock.RealDate;
    clock.offset = (clock.offset ?? 0) + ms;
    const { offset } = clock;
    // Only `new Date()` moves; a date made from parts or a timestamp is as asked.
    globalThis.Date = class extends Real {
      constructor(...args: number[]) {
        const [first = 0, month = 0, day = 1, ...time] = args;
        if (args.length === 0) {
          super(Real.now() + offset);
        } else if (args.length === 1) {
          super(first);
        } else {
          const [hours = 0, mins = 0, secs = 0, millis = 0] = time;
          super(first, month, day, hours, mins, secs, millis);
        }
      }
    } as DateConstructor;
  }, minutes * 60_000);
}

/** Picks what the open chat's bot thinks with, in its details (which stay open). */
async function thinkWith(page: Page, provider: string) {
  const thinksWith = page.getByRole("combobox", { name: "Thinks with" });
  if (!(await thinksWith.isVisible())) {
    await page.getByRole("button", { name: "Details" }).click();
  }
  await thinksWith.selectOption(provider);
}

async function say(page: Page, text: string, reply: string, count: number) {
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("composer").press("Enter");
  await expect(
    page.getByTestId("timeline").getByText(reply, { exact: true })
  ).toHaveCount(count);
}

const linesOf = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];

type Body = {
  messages: { role: string; content: string }[];
  tools?: unknown[];
};

test("a gateway turn's request starts with the last one's, though minutes passed", async () => {
  const { app, page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    for (const [n, text] of [
      "Plan my week",
      "Add the gym",
      "And rest",
    ].entries()) {
      // biome-ignore lint/performance/noAwaitInLoops: turns happen one after another, minutes apart.
      await moveClockOn(app, 3);
      await say(page, text, "Got it.", n + 1);
    }
    const turns = gateway.bodies
      .map((raw) => JSON.parse(raw) as Body)
      .filter((body) => body.tools)
      .slice(-3);
    for (const [i, turn] of turns.entries()) {
      // The time is in the note that ends the latest message, not the system prompt.
      expect(turn.messages.at(-1)?.content).toMatch(NOW_NOTE);
      const before = turns[i - 1];
      if (before) {
        expect(turn.messages[0]).toEqual(before.messages[0]);
        expect(turn.tools).toEqual(before.tools);
        expect(turn.messages.slice(0, before.messages.length)).toEqual(
          before.messages
        );
      }
    }
  } finally {
    await close();
  }
});

test("a Claude turn's prompt starts with the last one's blocks, which Claude Code reads from its cache", async () => {
  const { app, page, gateway, dataDir, close } = await launchApp();
  const state = join(dataDir, "fake-claude");
  try {
    writeFileSync(join(state, "signed-in"), "");
    await onboard(page, gateway.url);
    await thinkWith(page, "claude");
    for (const [n, text] of ["Hello", "How are you?", "Bye"].entries()) {
      // biome-ignore lint/performance/noAwaitInLoops: turns happen one after another, minutes apart.
      await moveClockOn(app, 3);
      await say(page, text, "Hello from Claude.", n + 1);
    }
    const marked = linesOf(join(state, "prompts.jsonl")).map(
      (message) =>
        (
          message.message as {
            content: { type: string; text: string; cache_control?: unknown }[];
          }
        ).content
    );
    // Only the last block is marked for the cache: where the next turn carries on.
    for (const blocks of marked) {
      expect(blocks.map((block) => Boolean(block.cache_control))).toEqual(
        blocks.map((_, i) => i === blocks.length - 1)
      );
    }
    const prompts = marked.map((blocks) =>
      blocks.map(({ type, text }) => ({ type, text }))
    );
    expect(prompts).toHaveLength(3);
    for (const [i, blocks] of prompts.entries()) {
      expect(blocks.at(-1)?.text).toMatch(NOW_NOTE);
      const before = prompts[i - 1];
      if (before) {
        expect(blocks.slice(0, before.length)).toEqual(before);
      }
    }
    // The intro turn ran on the gateway; Claude carries it on all the same.
    expect(prompts.at(-1)?.map((block) => block.text)).toEqual([
      expect.stringContaining("[You were just added to the team."),
      "You: Hi! What should I start on?",
      "Them: Hello",
      expect.stringMatching(NOW_NOTE),
      "You: Hello from Claude.",
      "Them: How are you?",
      expect.stringMatching(NOW_NOTE),
      "You: Hello from Claude.",
      "Them: Bye",
      expect.stringMatching(NOW_NOTE),
    ]);
    // Every turn gets the same system prompt.
    const systems = linesOf(join(state, "initialize.jsonl"))
      .map((init) => JSON.stringify(init.systemPrompt))
      .filter((prompt) => prompt !== '[""]');
    expect(new Set(systems).size).toBe(1);
  } finally {
    await close();
  }
});

test("a ChatGPT chat carries on one thread, and starts over once another plan took a turn", async () => {
  const { page, gateway, dataDir, close } = await launchApp({
    env: { FAKE_CODEX_SIGNED_IN: "1", FAKE_COPILOT_USER: "sam-hub" },
  });
  const requests = () => linesOf(join(dataDir, "Codex", "requests.jsonl"));
  const inputs = () =>
    requests()
      .filter(({ method }) => method === "turn/start")
      .map(({ params }) => JSON.stringify(params));
  const starts = () =>
    requests().filter(({ method }) => method === "thread/start");
  try {
    await onboard(page, gateway.url);
    await thinkWith(page, "codex");
    await say(page, "First message", "Got it.", 1);
    await say(page, "Second message", "Got it.", 2);
    // One thread; the second turn sends only what's new.
    expect(starts()).toHaveLength(1);
    expect(inputs()).toHaveLength(2);
    expect(inputs()[1]).toContain("Second message");
    expect(inputs()[1]).not.toContain("First message");

    // Copilot takes a turn, so Codex's thread no longer holds the whole chat.
    await thinkWith(page, "copilot");
    await say(page, "Third message", "Got it.", 3);
    await thinkWith(page, "codex");
    await say(page, "Fourth message", "Got it.", 4);
    expect(starts()).toHaveLength(2);
    const fresh = inputs().at(-1) ?? "";
    for (const text of ["First", "Third", "Fourth"]) {
      expect(fresh).toContain(`${text} message`);
    }
    // The old thread is let go.
    await expect
      .poll(() =>
        requests().filter(({ method }) => method === "thread/unsubscribe")
      )
      .toHaveLength(1);
  } finally {
    await close();
  }
});
