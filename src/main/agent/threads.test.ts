import { describe, expect, test } from "bun:test";
import type { HistoryLine } from "@/agent/history";
import type { ChatThread } from "@/agent/threads";
import {
  continueThread,
  HISTORY_CHUNK,
  HISTORY_ITEMS,
  keptThreads,
  noteLine,
  windowOf,
} from "@/agent/threads";
import type { Item } from "@/shared/types";

const item = (n: number): Item => ({
  id: `i${n}`,
  conversationId: "c",
  createdAt: n,
  kind: "user",
  text: `message ${n}`,
  attachments: [],
});
/** The chat's newest items, as the store hands them to a turn. */
const latest = (count: number) =>
  Array.from({ length: count }, (_, n) => item(n)).slice(-(HISTORY_ITEMS + 1));

const line = (
  id: string,
  text = id,
  role: HistoryLine["role"] = "user"
): HistoryLine => ({ id, role, text });

const thread = (lines: HistoryLine[], produced: string[] = []): ChatThread => ({
  anchor: lines[0]?.id,
  lines,
  produced,
  by: { provider: "codex", model: "" },
});

describe("windowOf", () => {
  test("a short chat is read whole", () => {
    expect(windowOf(latest(10), undefined)).toEqual({
      items: latest(10),
      older: false,
    });
  });

  test("past the limit the window starts in the same place for many turns, then drops a chunk at once", () => {
    let anchor: string | undefined;
    const starts: string[] = [];
    // A human message and a reply per turn, well past the limit.
    for (let count = 2; count <= 400; count += 2) {
      const { items } = windowOf(latest(count), anchor);
      expect(items.length).toBeLessThanOrEqual(HISTORY_ITEMS);
      if (count > HISTORY_ITEMS) {
        expect(items.length).toBeGreaterThanOrEqual(
          HISTORY_ITEMS - HISTORY_CHUNK
        );
      }
      anchor = items[0]?.id;
      if (starts.at(-1) !== anchor && anchor) {
        starts.push(anchor);
      }
    }
    // Sliding by one would move the start every turn after the first 40;
    // this moves it once every 21 turns.
    expect(starts).toEqual([
      "i0",
      "i42",
      "i84",
      "i126",
      "i168",
      "i210",
      "i252",
      "i294",
      "i336",
    ]);
  });

  test("a long chat read afresh starts from its newest chunk, and says there's more", () => {
    const { items, older } = windowOf(latest(200), undefined);
    expect(items.map((each) => each.id)).toEqual(
      latest(200)
        .slice(-(HISTORY_ITEMS - HISTORY_CHUNK))
        .map((each) => each.id)
    );
    expect(older).toBe(true);
  });
});

describe("continueThread", () => {
  const shown = [line("a"), line("b"), noteLine(1, "[Now: 9:00]")];

  test("carries on with the notes it showed, and says what's new to an engine that kept its thread", () => {
    expect(
      continueThread(thread(shown, ["r"]), [
        line("a"),
        line("b"),
        line("r", "Sure.", "assistant"),
        line("c"),
      ])
    ).toEqual({
      lines: [...shown, line("r", "Sure.", "assistant"), line("c")],
      since: [line("c")],
    });
  });

  test("starts over when the chat no longer lines up", () => {
    const now = [line("a"), line("b"), line("r"), line("c")];
    // An item the thread showed was removed, or it changed.
    expect(continueThread(thread(shown), [line("a"), line("c")])).toBeNull();
    expect(
      continueThread(thread(shown), [line("a"), line("b", "edited")])
    ).toBeNull();
    // One appeared among those it showed (a message another turn answered first).
    expect(
      continueThread(thread(shown), [line("a"), line("x"), line("b")])
    ).toBeNull();
    // The window dropped its oldest items.
    expect(continueThread(thread(shown), now.slice(1))).toBeNull();
    // What the bot did that turn was folded away, as a quiet routine run is.
    expect(
      continueThread(thread(shown, ["gone"]), [line("a"), line("b")])
    ).toBeNull();
    expect(continueThread(undefined, now)).toBeNull();
  });

  test("a thread full of notes starts over", () => {
    const many = Array.from({ length: 2 * HISTORY_ITEMS }, (_, n) =>
      n % 2 ? noteLine(n, "[Now]") : line(`i${n}`)
    );
    const items = many.filter((each) => !each.id.startsWith("note:"));
    expect(continueThread(thread(many), [...items, line("new")])).toBeNull();
  });
});

test("kept threads let the least recently used go past the limit", () => {
  const dropped: string[] = [];
  const kept = keptThreads<string>(2, (gone) => dropped.push(gone));
  kept.set("a", "thread a");
  kept.set("b", "thread b");
  kept.get("a");
  kept.set("c", "thread c");
  expect(dropped).toEqual(["thread b"]);
  // A chat that starts a new thread lets its old one go.
  kept.set("a", "thread a2");
  expect(dropped).toEqual(["thread b", "thread a"]);
  kept.delete("c");
  expect(dropped).toEqual(["thread b", "thread a", "thread c"]);
  expect(kept.get("a")).toBe("thread a2");
});
