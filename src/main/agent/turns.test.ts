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

const summary = (log: ReturnType<typeof createTurnLog>) =>
  log
    .entries()
    .map(({ job: { id, resumed }, started }) => [id, started, resumed]);

test("unfinished jobs outlive the session that started them, in order", () => {
  const store = openStore(":memory:", () => undefined);
  const first = createTurnLog(store);
  const a = first.add(job("a"));
  const b = first.add(job("b"));
  const c = first.add(job("c"));
  const d = first.add(job("d"), { started: true });
  first.start(a.id);
  first.finish(b.id);

  // The next launch reads the same store.
  const next = createTurnLog(store);
  expect(summary(next)).toEqual([
    [a.id, true, undefined],
    [c.id, false, undefined],
    [d.id, true, undefined],
  ]);
});

test("a crash while restoring loses nothing: each job stays until it's settled", () => {
  const store = openStore(":memory:", () => undefined);
  const first = createTurnLog(store);
  const cut = first.add(job("a"));
  first.start(cut.id);
  const waiting = first.add(job("b"));

  // The next launch requeues the job that was cut off, then goes down before reaching the rest.
  createTurnLog(store).requeue({ ...cut, resumed: true });

  const after = createTurnLog(store);
  expect(summary(after)).toEqual([
    [cut.id, false, true],
    [waiting.id, false, undefined],
  ]);
  after.finish(cut.id, waiting.id);
  expect(after.entries()).toEqual([]);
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
