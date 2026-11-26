import { expect, test } from "bun:test";
import {
  answerTrigger,
  coveredBy,
  createTurnLog,
  scopeHistory,
} from "@/agent/turns";
import type { Item } from "@/shared/types";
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
  // Outside callers' messages never share a turn, in either direction.
  const asked = log.add({ ...job("a"), messageId: "m1" });
  expect(coveredBy([asked], { ...job("a"), messageId: "m2" })).toBeUndefined();
  expect(coveredBy([asked], job("a"))).toBeUndefined();
});

test("each caller's turn reads up to its own message, and leaves others' to their turns", () => {
  const at = (id: string, createdAt: number) => ({
    id,
    createdAt,
    conversationId: "dm:qa",
  });
  const asked = (id: string, createdAt: number): Item => ({
    ...at(id, createdAt),
    kind: "user",
    text: id,
    attachments: [],
  });
  const chat: Item[] = [
    asked("earlier", 1),
    { ...at("answer", 2), kind: "bot", botId: "qa", text: "Done." },
    asked("first caller", 3),
    asked("second caller", 4),
    {
      ...at("working", 5),
      kind: "event",
      botId: "qa",
      icon: "terminal",
      text: "Ran ls",
    },
    asked("in the app", 6),
  ];
  const ids = (items: Item[]) => items.map((item) => item.id);

  // The first caller's turn: nothing after its message but its own work.
  expect(
    ids(scopeHistory(chat, "first caller", new Set(["second caller"])))
  ).toEqual(["earlier", "answer", "first caller", "working"]);
  // A turn from the app reads everything except what callers still wait on.
  expect(
    ids(
      scopeHistory(chat, undefined, new Set(["first caller", "second caller"]))
    )
  ).toEqual(["earlier", "answer", "working", "in the app"]);
  expect(scopeHistory(chat, undefined, new Set())).toEqual(chat);
});

test("a caller's turn is told which message it answers", () => {
  expect(answerTrigger({ text: "is main green?", source: "Claude Code" })).toBe(
    '[Answer the message sent from Claude Code above, the one that starts "is main green?".]'
  );
  const piped = answerTrigger({
    text: `why does this fail?\n\n\`\`\`\n${"x".repeat(500)}\n\`\`\``,
  });
  expect(piped).toBe(
    '[Answer the message sent from outside the app above, the one that starts "why does this fail?".]'
  );
  expect(answerTrigger({ text: "y".repeat(500) })).toContain(
    `"${"y".repeat(119)}…"`
  );
});
