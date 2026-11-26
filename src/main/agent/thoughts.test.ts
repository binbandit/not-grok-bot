import { expect, test } from "bun:test";
import { createThoughts } from "@/agent/thoughts";
import type { ThoughtsItem } from "@/shared/types";

/** A chat that keeps what was posted, and a clock the test moves by hand. */
function setup() {
  const posted: ThoughtsItem[] = [];
  let time = 0;
  const chat = {
    post: (item: Omit<ThoughtsItem, "id" | "createdAt">) => {
      const full = { ...item, id: `t${posted.length}`, createdAt: time };
      posted.push(full);
      return full;
    },
    update: () => undefined,
  };
  const thoughts = createThoughts(chat, "c", "ada", () => time);
  return {
    thoughts,
    posted,
    wait: (ms: number) => {
      time += ms;
    },
  };
}

test("stretches of thinking before a reply share one item, timed without the tool calls between", () => {
  const { thoughts, posted, wait } = setup();
  thoughts.start();
  wait(2000); // Summaries arrive after the thinking starts; that time counts.
  thoughts.append("**Reading** the page.");
  wait(1000);
  thoughts.end();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ streaming: false, durationMs: 3000 });

  wait(30_000); // A tool call.
  thoughts.start();
  thoughts.append("  ");
  thoughts.append("Found the price.");
  wait(1000);
  thoughts.end();
  thoughts.finish();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({
    text: "**Reading** the page.\n\nFound the price.",
    durationMs: 4000,
    streaming: false,
  });
});

test("thoughts after a reply get an item of their own", () => {
  const { thoughts, posted, wait } = setup();
  thoughts.append("First.");
  wait(1000);
  thoughts.finish();
  thoughts.append("Second.");
  wait(500);
  thoughts.end();
  expect(posted.map(({ text, durationMs }) => ({ text, durationMs }))).toEqual([
    { text: "First.", durationMs: 1000 },
    { text: "Second.", durationMs: 500 },
  ]);
});

test("reasoning with no words posts nothing, but its time counts toward the next thoughts", () => {
  const { thoughts, posted, wait } = setup();
  thoughts.start();
  wait(3000);
  thoughts.end();
  expect(posted).toHaveLength(0);
  thoughts.append("Now I see.");
  wait(1000);
  thoughts.end();
  expect(posted[0]?.durationMs).toBe(4000);

  // A reply in between drops the time of silent reasoning before it.
  thoughts.finish();
  thoughts.start();
  wait(3000);
  thoughts.finish();
  expect(posted).toHaveLength(1);
});

test("a turn cut off mid-thought stops streaming", () => {
  const { thoughts, posted, wait } = setup();
  thoughts.append("Let me think… ");
  wait(1500);
  thoughts.finish();
  expect(posted[0]).toMatchObject({
    text: "Let me think…",
    durationMs: 1500,
    streaming: false,
  });
});
