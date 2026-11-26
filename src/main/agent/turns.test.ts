import { expect, test } from "bun:test";
import { coveredBy, createTurnLog } from "@/agent/turns";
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

test("a pending turn covers a new one for the same chat, and a routine's pending run its next", () => {
  const store = openStore(":memory:", () => undefined);
  const log = createTurnLog(store);
  const routine = (routineId: string) =>
    ({ ...job("dm:bot"), kind: "routine", routineId }) as const;
  const queue = [
    log.add(job("a")),
    log.add(routine("ci")),
    log.add({ ...job("b"), kind: "wake" }),
  ];

  expect(coveredBy(queue, { ...job("a"), kind: "mention" })).toBe(queue[0]);
  expect(coveredBy(queue, routine("ci"))).toBe(queue[1]);
  // Another routine, another chat, or an assignment each need a turn of their own.
  expect(coveredBy(queue, routine("deps"))).toBeUndefined();
  expect(coveredBy(queue, job("c"))).toBeUndefined();
  expect(coveredBy(queue, { ...job("b"), kind: "wake" })).toBeUndefined();
});
