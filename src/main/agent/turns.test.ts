import { expect, test } from "bun:test";
import { createTurnLog } from "@/agent/turns";
import { openStore } from "@/store";

const job = (conversationId: string) =>
  ({
    botId: "bot",
    conversationId,
    kind: "user",
    trigger: null,
    hops: 0,
  }) as const;

test("unfinished jobs outlive the session that started them, in order", () => {
  const store = openStore(":memory:", () => undefined);
  const first = createTurnLog(store);
  const a = first.add(job("a"));
  const b = first.add(job("b"));
  const c = first.add(job("c"));
  first.start(a.id);
  first.finish(b.id);

  // The next launch reads the same store.
  const next = createTurnLog(store);
  expect(
    next.takeAll().map(({ job: { id }, started }) => [id, started])
  ).toEqual([
    [a.id, true],
    [c.id, false],
  ]);
  expect(next.takeAll()).toEqual([]);
});
