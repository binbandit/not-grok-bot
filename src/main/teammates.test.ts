import { beforeEach, expect, test } from "bun:test";
import { fillTemplate, TEAMMATE_TEMPLATES } from "@/shared/teammate-templates";
import type { Routine } from "@/shared/types";
import type { Store } from "@/store";
import { openStore } from "@/store";
import { addTemplateWatches } from "@/teammates";

// Teammates hired before routines could watch get their template's watch, but
// only on routines still exactly as the template wrote them.

const facts = { repo: "anvil", base: "main", chief: "anvil Chief" };
const [ci, reviewer] = TEAMMATE_TEMPLATES;
let store: Store;

const bot = (id: string, name: string, projectId?: string) =>
  store.bots.put({
    id,
    name,
    role: "",
    instructions: "",
    mark: { color: "blue", shape: "circle" },
    connectorIds: [],
    createdAt: 0,
    projectId,
  });
const routine = (id: string, botId: string, patch: Partial<Routine>) =>
  store.routines.put({
    id,
    botId,
    name: "",
    instructions: "",
    cron: "*/10 * * * *",
    enabled: true,
    lastRunAt: null,
    createdAt: 0,
    ...patch,
  });

beforeEach(() => {
  store = openStore(":memory:", () => undefined);
  store.projects.put({
    id: "p1",
    name: "anvil",
    repoPath: "/tmp/anvil",
    baseBranch: "main",
    chiefBotId: "chief",
    createdAt: 0,
  });
  bot("chief", "anvil Chief", "p1");
  bot("ci", "anvil CI Watcher", "p1");
  bot("reviewer", "anvil PR Reviewer", "p1");
  bot("outsider", "CI Watcher");
});

test("an untouched template routine gets its watch, once; edited ones and other bots' don't", () => {
  const [watchCi] = ci?.routines ?? [];
  const [review] = reviewer?.routines ?? [];
  if (!(watchCi && review)) {
    throw new Error("The templates changed.");
  }
  routine("untouched", "ci", {
    name: watchCi.name,
    instructions: fillTemplate(watchCi.instructions, facts),
  });
  routine("edited", "reviewer", {
    name: review.name,
    instructions: `${fillTemplate(review.instructions, facts)} Be brief.`,
  });
  routine("outside", "outsider", {
    name: watchCi.name,
    instructions: fillTemplate(watchCi.instructions, facts),
  });

  addTemplateWatches(store);
  expect(store.routines.get("untouched")?.watch).toEqual(
    watchCi.watch.map((command) => fillTemplate(command, facts))
  );
  // The model it runs on is the human's call, not the upgrade's.
  expect(store.routines.get("untouched")?.light).toBeUndefined();
  expect(store.routines.get("edited")?.watch).toBeUndefined();
  expect(store.routines.get("outside")?.watch).toBeUndefined();

  // Cleared afterwards, it stays cleared.
  const cleared = store.routines.get("untouched");
  if (cleared) {
    store.routines.put({ ...cleared, watch: undefined });
  }
  addTemplateWatches(store);
  expect(store.routines.get("untouched")?.watch).toBeUndefined();
});
