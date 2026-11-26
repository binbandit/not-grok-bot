import { expect, test } from "bun:test";
import type { DigestTask } from "@/digest";
import { composeDigest, digestDue, digestHeadline, standupDue } from "@/digest";
import type { ShippedTask } from "@/shared/types";

const byPolicy: ShippedTask = {
  name: "fix-login",
  title: "Fix the login redirect",
  url: "https://github.com/acme/app/pull/12",
  risk: "low",
  by: "policy",
  at: 200,
};
const byHuman: ShippedTask = {
  name: "add-docs",
  title: "Add docs",
  by: "human",
  at: 210,
};
const shipped = [byPolicy, byHuman];
const ready: DigestTask = {
  name: "add-auth",
  title: "Add auth middleware",
  stage: "ready",
  label: "PR open",
  risk: "high",
  reason: "Touches sessions",
  url: "https://github.com/acme/app/pull/13",
  settledAt: 220,
};
const blocked: DigestTask = {
  name: "migrate-db",
  title: "Migrate the users table",
  stage: "blocked",
  label: "Blocked",
  blocker: "Which column is the source of truth?",
  settledAt: 230,
};
const working: DigestTask = {
  name: "speed-up",
  title: "Speed up the build",
  stage: "working",
  label: "Working",
};

test("a batch digest heads with the counts, then lists each with its risk and link", () => {
  const digest = composeDigest({
    kind: "batch",
    projectName: "app",
    shipped,
    tasks: [ready, blocked],
    queued: 0,
  });
  expect(
    digest
  ).toBe(`**Batch done in app:** 2 shipped, 1 ready for you, 1 blocked.

**Shipped**
- fix-login: Fix the login redirect · low risk · merged by policy · [#12](https://github.com/acme/app/pull/12)
- add-docs: Add docs

**Ready for you**
- add-auth: Add auth middleware · high risk: Touches sessions · [#13](https://github.com/acme/app/pull/13)

**Blocked**
- migrate-db: Migrate the users table. Which column is the source of truth?`);
  expect(digestHeadline(digest)).toBe(
    "Batch done in app: 2 shipped, 1 ready for you, 1 blocked."
  );
});

test("a standup also covers what's in flight and queued, and caps long lists", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({
    ...byHuman,
    name: `task-${i}`,
    title: `Task ${i}`,
    by: "policy" as const,
    at: i,
  }));
  const standup = composeDigest({
    kind: "standup",
    projectName: "app",
    shipped: many,
    tasks: [working],
    queued: 3,
  });
  expect(standup.split("\n")[0]).toBe(
    "**Standup for app:** 10 shipped, 1 in flight, 3 queued since yesterday."
  );
  expect(standup).toContain(
    "- task-7: Task 7 · merged by policy\n- and 2 more"
  );
  expect(standup).toContain(
    "**In flight**\n- speed-up: Speed up the build · working"
  );
  expect(standup).toContain("3 tasks queued behind them.");
});

test("a digest is due once a batch settles with news since the last one", () => {
  const base = { queued: 0, shipped: [], since: 100 };
  expect(digestDue({ ...base, tasks: [ready, blocked] })).toBe(true);
  // Still working or queued: the batch isn't done.
  expect(digestDue({ ...base, tasks: [ready, working] })).toBe(false);
  expect(digestDue({ ...base, queued: 1, tasks: [ready] })).toBe(false);
  expect(
    digestDue({ ...base, tasks: [{ stage: "reviewing", settledAt: 220 }] })
  ).toBe(false);
  // Nothing new since the last digest: stay quiet.
  expect(digestDue({ ...base, since: 300, tasks: [ready] })).toBe(false);
  // A merge under the policy is news; one the human made isn't.
  expect(
    digestDue({ ...base, since: 205, tasks: [], shipped: [byPolicy] })
  ).toBe(false);
  expect(
    digestDue({ ...base, since: 150, tasks: [], shipped: [byPolicy] })
  ).toBe(true);
  expect(
    digestDue({ ...base, since: 150, tasks: [], shipped: [byHuman] })
  ).toBe(false);
});

test("the standup is due once a day, from the morning on", () => {
  const at = (day: number, hour: number) =>
    new Date(2026, 10, day, hour, 0, 0).getTime();
  // Yesterday's went out; today's is due from 9.
  expect(standupDue(new Date(at(26, 8)), at(25, 9))).toBe(false);
  expect(standupDue(new Date(at(26, 9)), at(25, 9))).toBe(true);
  expect(standupDue(new Date(at(26, 15)), at(25, 9))).toBe(true);
  // Already sent today.
  expect(standupDue(new Date(at(26, 15)), at(26, 9))).toBe(false);
  // A project added this afternoon waits for tomorrow morning.
  expect(standupDue(new Date(at(26, 16)), at(26, 14))).toBe(false);
});
