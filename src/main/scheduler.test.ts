import { afterEach, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createScheduler, nextRun } from "@/scheduler";
import type { Routine } from "@/shared/types";
import { openStore } from "@/store";

const store = openStore(":memory:", () => undefined);
const routine = (patch: Partial<Routine>): Routine => ({
  id: "r1",
  botId: "b1",
  name: "Tick",
  instructions: "Say tick",
  cron: "* * * * * *",
  enabled: true,
  lastRunAt: null,
  createdAt: 0,
  ...patch,
});
let scheduler: ReturnType<typeof createScheduler> | undefined;
afterEach(() => scheduler?.stop());

test("enabled routines fire on their schedule; paused ones don't", async () => {
  const fired: string[] = [];
  store.routines.put(routine({ id: "on", name: "On" }));
  store.routines.put(routine({ id: "off", name: "Off", enabled: false }));
  scheduler = createScheduler(store, (due) => {
    fired.push(due.name);
  });
  scheduler.sync();
  await sleep(1500);
  expect(fired).toContain("On");
  expect(fired).not.toContain("Off");
});

test("rescheduling picks up edits and drops deleted routines", async () => {
  const fired: string[] = [];
  scheduler = createScheduler(store, (due) => {
    fired.push(due.id);
  });
  store.routines.delete("on");
  store.routines.put(routine({ id: "off", enabled: true }));
  scheduler.sync();
  await sleep(1500);
  expect(fired).toContain("off");
  expect(fired).not.toContain("on");
});

test("nextRun reads standard cron in local time", () => {
  const next = nextRun("41 8 * * 0");
  const date = new Date(next ?? 0);
  expect([date.getDay(), date.getHours(), date.getMinutes()]).toEqual([
    0, 8, 41,
  ]);
});
