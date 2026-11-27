import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterCheck,
  afterRun,
  createRoutineWatch,
  fingerprintOf,
  runWatch,
  watchProblem,
} from "@/routine-watch";
import type { Routine } from "@/shared/types";
import type { Store } from "@/store";
import { openStore } from "@/store";

const folder = () => mkdtempSync(join(tmpdir(), "ngb-watch-"));

test("a watch may only use commands that run without asking", () => {
  const here = folder();
  writeFileSync(join(here, "status.txt"), "green\n");
  expect(
    watchProblem(
      [
        "gh pr list --state open --json number,headRefOid",
        `gh run list --json conclusion --jq 'map(select(.conclusion != ""))'`,
        "git log -1 --format=%H",
        "cat status.txt",
      ],
      here
    )
  ).toBeNull();
  for (const asks of [
    "curl -s https://status.example.com",
    "gh pr list | head -1",
    "gh pr list && rm -rf ~",
    "gh pr merge 3",
    "gh api repos/acme/demo",
    "cat /etc/hosts",
  ]) {
    expect(watchProblem([asks], here)).toContain(`\`${asks}\``);
  }
  expect(
    watchProblem(
      Array.from({ length: 6 }, () => "git status"),
      here
    )
  ).toContain("at most");
});

test("the same output gives the same fingerprint; other output or other commands, another", () => {
  const one = fingerprintOf(["gh pr list"], ["[1]"]);
  expect(fingerprintOf(["gh pr list"], ["[1]"])).toBe(one);
  expect(fingerprintOf(["gh pr list"], ["[1,2]"])).not.toBe(one);
  expect(fingerprintOf(["gh issue list"], ["[1]"])).not.toBe(one);
  // Output can't leak from one command into the next.
  expect(fingerprintOf(["a", "b"], ["xy", ""])).not.toBe(
    fingerprintOf(["a", "b"], ["x", "y"])
  );
});

test("a new fingerprint wakes the bot, and counts as seen only once its run finishes", () => {
  const idle = (at: number) => ({ at, busy: false });
  const first = afterCheck(undefined, { fingerprint: "A" }, idle(1));
  expect(first).toEqual({ watched: { at: 1, waking: "A" }, wake: true });
  // Its run is still waiting or running: the same output doesn't wake it twice.
  expect(
    afterCheck(first.watched, { fingerprint: "A" }, { at: 2, busy: true })
  ).toEqual({ watched: { at: 2, waking: "A" }, wake: false });
  // The bot is idle and it still hasn't seen it (the run failed or never ran): news again.
  expect(afterCheck(first.watched, { fingerprint: "A" }, idle(2)).wake).toBe(
    true
  );
  // Busy with something else, a newer change still wakes it (the runner coalesces).
  expect(
    afterCheck(first.watched, { fingerprint: "B" }, { at: 2, busy: true }).wake
  ).toBe(true);
  const seen = afterRun(first.watched);
  expect(seen).toEqual({ at: 1, seen: "A" });
  expect(afterCheck(seen, { fingerprint: "A" }, idle(3))).toEqual({
    watched: { at: 3, seen: "A" },
    wake: false,
  });
  expect(afterCheck(seen, { fingerprint: "B" }, idle(4))).toEqual({
    watched: { at: 4, seen: "A", waking: "B" },
    wake: true,
  });
});

test("a check that fails says why and never wakes the bot; the next good one clears it", () => {
  const failed = afterCheck(
    { at: 1, seen: "A" },
    { error: "You are not logged into any GitHub hosts." },
    { at: 2, busy: false }
  );
  expect(failed).toEqual({
    watched: {
      at: 2,
      seen: "A",
      error: "You are not logged into any GitHub hosts.",
    },
    wake: false,
  });
  expect(
    afterCheck(failed.watched, { fingerprint: "A" }, { at: 3, busy: false })
      .watched
  ).toEqual({
    at: 3,
    seen: "A",
  });
});

test("runWatch runs the commands in the bot's folder and says why one failed", async () => {
  const here = folder();
  writeFileSync(join(here, "status.txt"), "green\n");
  const green = await runWatch(["cat status.txt"], here);
  expect(green).toEqual({
    fingerprint: fingerprintOf(["cat status.txt"], ["green\n"]),
  });
  // Not a repo: git's own words come back.
  const outcome = await runWatch(["git log -1"], here);
  expect("error" in outcome && outcome.error).toContain("not a git repository");
  expect(await runWatch(["curl -s https://example.com"], here)).toEqual({
    error: expect.stringContaining("would need approval"),
  });
});

let store: Store;
const routine: Routine = {
  id: "watch-ci",
  botId: "b1",
  name: "Watch CI",
  instructions: "Check CI on main.",
  cron: "*/10 * * * *",
  enabled: true,
  lastRunAt: null,
  createdAt: 0,
  watch: ["cat status.txt"],
};

beforeEach(() => {
  store = openStore(":memory:", () => undefined);
  store.bots.put({
    id: "b1",
    name: "CI Watcher",
    role: "Watches CI",
    instructions: "",
    mark: { color: "blue", shape: "circle" },
    connectorIds: [],
    createdAt: 0,
  });
  store.routines.put(routine);
});

test("over many ticks, the bot wakes once for each change and never for the same output", async () => {
  const here = folder();
  const status = join(here, "status.txt");
  writeFileSync(status, "run 41: success\n");
  const woken: Routine[] = [];
  const watch = createRoutineWatch({
    store,
    workspaceFor: () => ({ root: here }),
    isIdle: () => true,
    wake: (due) => {
      woken.push(due);
      // The run finishes cleanly, as routine-runs.ts records it.
      const latest = store.routines.get(due.id);
      if (latest) {
        store.routines.put({ ...latest, watched: afterRun(latest.watched) });
      }
    },
  });
  const tick = () => watch.due(store.routines.get(routine.id) ?? routine);

  for (let i = 0; i < 10; i++) {
    // biome-ignore lint/performance/noAwaitInLoops: ticks come one after another.
    await tick();
  }
  expect(woken).toHaveLength(1);
  writeFileSync(status, "run 42: failure\n");
  for (let i = 0; i < 10; i++) {
    // biome-ignore lint/performance/noAwaitInLoops: ticks come one after another.
    await tick();
  }
  expect(woken).toHaveLength(2);
  // What it hands the runner carries the check, so queuing it keeps that.
  expect(woken[1]?.watched?.waking).toBeString();
  expect(store.routines.get(routine.id)?.watched?.at).toBeGreaterThan(0);
});

test("a failing check doesn't wake the bot and shows on the routine; one without a watch always wakes", async () => {
  const here = folder();
  const woken: string[] = [];
  const watch = createRoutineWatch({
    store,
    workspaceFor: () => ({ root: here }),
    isIdle: () => true,
    wake: (due) => woken.push(due.id),
  });
  // There's no status.txt to read yet.
  await watch.due(routine);
  expect(woken).toEqual([]);
  expect(store.routines.get(routine.id)?.watched?.error).toBe(
    "cat: status.txt: No such file or directory"
  );

  const plain = { ...routine, id: "plain", watch: undefined };
  store.routines.put(plain);
  await watch.due(plain);
  await watch.due(plain);
  expect(woken).toEqual(["plain", "plain"]);
});

test("a routine switched off or given new commands while it looked doesn't wake", async () => {
  const here = folder();
  writeFileSync(join(here, "status.txt"), "green\n");
  const woken: string[] = [];
  const watch = createRoutineWatch({
    store,
    workspaceFor: () => {
      store.routines.put({ ...routine, watch: ["git status"] });
      return { root: here };
    },
    isIdle: () => true,
    wake: (due) => woken.push(due.id),
  });
  await watch.due(routine);
  expect(woken).toEqual([]);
});

test("ticks while its run is still going don't queue another for the same news", async () => {
  const here = folder();
  writeFileSync(join(here, "status.txt"), "run 42: failure\n");
  let running = false;
  const woken: string[] = [];
  const watch = createRoutineWatch({
    store,
    workspaceFor: () => ({ root: here }),
    isIdle: () => !running,
    wake: (due) => {
      woken.push(due.id);
      running = true;
    },
  });
  const tick = () => watch.due(store.routines.get(routine.id) ?? routine);
  await tick();
  await tick();
  await tick();
  expect(woken).toHaveLength(1);
  // It stopped without finishing: once the bot is free, the news wakes it again.
  running = false;
  await tick();
  expect(woken).toHaveLength(2);
});
