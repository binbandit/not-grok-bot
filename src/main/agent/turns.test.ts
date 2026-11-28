import { expect, test } from "bun:test";
import { isBackgroundJob } from "@/agent/background-work";
import {
  answerTrigger,
  createTurnLog,
  foldInto,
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

test("a routine's waiting or running run covers its next one", () => {
  const store = openStore(":memory:", () => undefined);
  const log = createTurnLog(store);
  const routine = (routineId: string) =>
    ({ ...job("dm:bot"), kind: "routine", routineId }) as const;
  const ci = log.add(routine("ci"));
  const queue = [log.add(job("a")), ci];
  expect(foldInto(queue, routine("ci"))).toEqual({ into: ci, as: ci });
  expect(foldInto(queue, routine("deps"))).toBeUndefined();
  // A run that takes longer than its schedule doesn't get a second one queued behind it.
  const runningNow = log.add(routine("deps"));
  expect(foldInto([], routine("deps"), { running: runningNow })?.into).toBe(
    runningNow
  );
});

test("reports, messages and the human's lines fold into the turn already waiting in that chat", () => {
  const store = openStore(":memory:", () => undefined);
  const log = createTurnLog(store);
  const report = (name: string) =>
    ({
      ...job("dm:chief"),
      kind: "wake",
      trigger: `[Task bot ${name} reported "done" (above).]`,
    }) as const;
  const waiting = log.add(report("a"));

  // A second report joins the first: one turn reads both.
  const folded = foldInto([waiting], report("b"));
  expect(folded?.into).toBe(waiting);
  expect(folded?.as).toMatchObject({
    id: waiting.id,
    kind: "wake",
    trigger: `[Task bot a reported "done" (above).]\n\n[Task bot b reported "done" (above).]`,
  });
  // The same report twice is said once.
  expect(foldInto([waiting], report("a"))?.as.trigger).toBe(waiting.trigger);

  // The human's message joins it too, and then it's theirs: not background, not silent.
  const theirs = foldInto([waiting], job("dm:chief"))?.as;
  expect(theirs).toMatchObject({ kind: "wake", withHuman: true });
  expect(isBackgroundJob(theirs ?? waiting)).toBe(false);
  // A teammate's message folds into the human's turn, which stays theirs.
  const human = log.add(job("dm:chief"));
  expect(
    foldInto([human], {
      ...job("dm:chief"),
      kind: "message",
      background: true,
      trigger: "[Researcher sent you the message above while you were busy.]",
    })?.as
  ).toMatchObject({ kind: "user", background: false });

  // Another chat, or an intro, each need a turn of their own.
  expect(foldInto([waiting], job("dm:other"))).toBeUndefined();
  expect(
    foldInto([log.add({ ...job("dm:chief"), kind: "intro" })], job("dm:chief"))
  ).toBeUndefined();
});

test("the human's message never waits with a turn held for its plan; background work does", () => {
  const store = openStore(":memory:", () => undefined);
  const log = createTurnLog(store);
  const held = log.add({ ...job("dm:bot"), kind: "wake", trigger: "[One]" });
  const parked = (id: string) => id === held.id;
  expect(foldInto([held], job("dm:bot"), { parked })).toBeUndefined();
  expect(
    foldInto(
      [held],
      { ...job("dm:bot"), kind: "wake", trigger: "[Two]" },
      {
        parked,
      }
    )?.as.trigger
  ).toBe("[One]\n\n[Two]");
});

test("outside callers' messages never share a turn, in either direction", () => {
  const store = openStore(":memory:", () => undefined);
  const log = createTurnLog(store);
  const asked = log.add({ ...job("a"), messageId: "m1" });
  expect(foldInto([asked], { ...job("a"), messageId: "m2" })).toBeUndefined();
  expect(foldInto([asked], job("a"))).toBeUndefined();
});

test("a waiting job can be rewritten without losing whether it started", () => {
  const store = openStore(":memory:", () => undefined);
  const log = createTurnLog(store);
  const cut = log.add(job("a"), { started: true });
  log.update({ ...cut, trigger: "[More]" });
  expect(log.entries()).toEqual([
    { job: { ...cut, trigger: "[More]" }, started: true },
  ]);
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
