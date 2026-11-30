import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

// A gateway model that reasons out loud (reasoning_content, see mock-gateway.ts).

const THOUGHT_FOR = /^Thought for (?:a moment|\d+s)$/u;

test("a bot's thoughts sit above its reply, open and fold, and stay out of its history", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const timeline = page.getByTestId("timeline");
    const composer = page.getByTestId("composer");

    await composer.fill("Think it over: what should I drink?");
    await composer.press("Enter");
    await expect(timeline.getByText("Thinking…")).toBeVisible();

    const reply = timeline.getByText("Coffee, after some thought.");
    await expect(reply).toBeVisible();
    const thoughts = timeline.getByRole("button", { name: THOUGHT_FOR });
    await expect(thoughts).toHaveAttribute("aria-expanded", "false");
    await expect(timeline.getByText("Weighing it up")).toHaveCount(0);
    const [line, bubble] = await Promise.all([
      thoughts.boundingBox(),
      reply.boundingBox(),
    ]);
    expect(line?.y ?? 0).toBeLessThan(bubble?.y ?? 0);

    // Opening it shows the reasoning as Markdown; clicking again folds it away.
    await thoughts.click();
    await expect(
      timeline.locator("strong", { hasText: "Weighing it up" })
    ).toBeVisible();
    await expect(timeline.getByText("A strong cup wins.")).toBeVisible();
    await thoughts.click();
    await expect(timeline.getByText("Weighing it up")).toHaveCount(0);

    // The bot's next turn sees its reply but never what it thought.
    // (Plain thanks would get a reaction, see reactions.spec.ts.)
    await composer.fill("And tomorrow?");
    await composer.press("Enter");
    await expect(timeline.getByText("Got it.")).toBeVisible();
    const sent = JSON.stringify(gateway.requests.at(-1));
    expect(sent).toContain("Coffee, after some thought.");
    expect(sent).not.toContain("Weighing it up");
    expect(sent).not.toContain("strong cup");
  } finally {
    await close();
  }
});
