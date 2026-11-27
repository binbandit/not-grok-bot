import { expect, test } from "bun:test";
import { Cron } from "croner";
import { readsOnly } from "@/shared/approval-rules";
import type { TeammateTemplate } from "@/shared/teammate-templates";
import { fillTemplate, TEAMMATE_TEMPLATES } from "@/shared/teammate-templates";

const facts = { repo: "app", base: "trunk", chief: "app Chief" };
const PLACEHOLDER = /\{(?:repo|base|chief)\}/u;

test("each teammate's job and routines name its repo, base branch and chief once filled in", () => {
  for (const template of TEAMMATE_TEMPLATES) {
    const texts = [
      template.instructions,
      ...template.routines.map(({ instructions }) => instructions),
    ].map((text) => fillTemplate(text, facts));
    expect(texts.join("\n")).not.toMatch(PLACEHOLDER);
    expect(texts[0]).toContain("app");
    for (const routine of template.routines) {
      // Every schedule is valid cron that actually runs.
      expect(new Cron(routine.cron, { paused: true }).nextRun()).not.toBeNull();
    }
  }
});

test("teammates hand changes to the chief rather than making them", () => {
  for (const template of TEAMMATE_TEMPLATES) {
    const job = fillTemplate(template.instructions, facts);
    expect(job).toContain("app Chief");
    expect(job).toContain("message_bot");
  }
  const ci = TEAMMATE_TEMPLATES.find(({ id }) => id === "ci-watcher");
  expect(fillTemplate(ci?.routines[0]?.instructions ?? "", facts)).toContain(
    "gh run list --branch trunk"
  );
});

test("the frequent checks watch with commands the app runs without asking, and the quick ones are light", () => {
  const templates: readonly TeammateTemplate[] = TEAMMATE_TEMPLATES;
  const first = Object.fromEntries(
    templates.map(({ id, routines: [routine] }) => [id, routine])
  );
  for (const routine of Object.values(first)) {
    for (const command of routine?.watch ?? []) {
      const filled = fillTemplate(command, facts);
      expect(filled).not.toMatch(PLACEHOLDER);
      expect(readsOnly(filled)).toBe(true);
    }
  }
  expect(first["ci-watcher"]?.watch?.[0]).toStartWith(
    "gh run list --branch {base}"
  );
  // Weekly is rare enough to run in full.
  expect(first["dependency-gardener"]?.watch).toBeUndefined();
  expect(Object.keys(first).filter((id) => first[id]?.light === true)).toEqual([
    "ci-watcher",
    "issue-triager",
  ]);
});
