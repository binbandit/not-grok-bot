import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// A chat with hundreds of messages opens at its latest one, and scrolling up
// through it never jumps, all the way to its first message.

const INTRO = "Hi! What should I start on?";
/** Short of the 600 latest messages a chat loads, so the first one is there to reach. */
const COUNT = 300;

/** The little of the DOM these checks touch (the e2e tsconfig has no DOM types). */
type Element = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  getAttribute: (name: string) => string | null;
  getBoundingClientRect: () => { top: number };
};
declare const document: {
  querySelector: (selector: string) => Element | null;
};
declare const requestAnimationFrame: (callback: () => void) => number;

/** Adds `COUNT` older messages, alternating between you and the bot, before the bot's hello. */
function seedHistory(file: string, conversationId: string) {
  const db = new DatabaseSync(file);
  const put = db.prepare(
    "INSERT INTO items (id, conversation_id, created_at, data) VALUES (?, ?, ?, ?)"
  );
  const start = Date.now() - 86_400_000;
  db.exec("BEGIN");
  for (let n = 1; n <= COUNT; n++) {
    const item = {
      id: `history-${n}`,
      conversationId,
      createdAt: start + n * 1000,
      text: `Message ${n}`,
      ...(n % 2 === 0
        ? { kind: "bot", botId: conversationId.slice("dm:".length) }
        : { kind: "user", attachments: [] }),
    };
    put.run(item.id, conversationId, item.createdAt, JSON.stringify(item));
  }
  db.exec("COMMIT");
  db.close();
}

test("a long chat opens at its latest message and scrolls up to its first without jumping", async () => {
  const launched = await launchApp();
  try {
    await onboard(launched.page, launched.gateway.url);
    const conversationId = await launched.page
      .locator("aside [data-conversation]")
      .first()
      .getAttribute("data-conversation");
    if (!conversationId) {
      throw new Error("No chat");
    }
    const { page } = await launched.restart({
      whileClosed: () =>
        seedHistory(join(launched.dataDir, "not-grok-bot.db"), conversationId),
    });
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText(INTRO)).toBeVisible();
    const fromBottom = () =>
      page.evaluate(() => {
        const element = document.querySelector('[data-testid="timeline"]');
        return element
          ? element.scrollHeight - element.scrollTop - element.clientHeight
          : null;
      });
    expect(await fromBottom()).toBeLessThan(2);

    // At the top of what's on screen, older messages come in above without moving what you're reading.
    const reading = await page.evaluate(async () => {
      const element = document.querySelector('[data-testid="timeline"]');
      const oldest = document.querySelector("[data-item-id]");
      if (!(element && oldest)) {
        return null;
      }
      element.scrollTop = 0;
      const id = oldest.getAttribute("data-item-id");
      const before = oldest.getBoundingClientRect().top;
      for (let frame = 0; frame < 5; frame++) {
        // biome-ignore lint/performance/noAwaitInLoops: waits frame by frame.
        await new Promise((done) => requestAnimationFrame(() => done(null)));
      }
      const after = document
        .querySelector(`[data-item-id="${id}"]`)
        ?.getBoundingClientRect().top;
      return { before, after };
    });
    expect(reading?.after).toBeCloseTo(reading?.before ?? Number.NaN, 0);

    // Scrolling on up reaches the very first message.
    const box = await timeline.boundingBox();
    if (!box) {
      throw new Error("No timeline");
    }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const first = timeline.getByText("Message 1", { exact: true });
    await expect(async () => {
      await page.mouse.wheel(0, -5000);
      await expect(first).toBeVisible({ timeout: 50 });
    }).toPass({ intervals: [50], timeout: 20_000 });
  } finally {
    await launched.close();
  }
});
