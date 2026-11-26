import { expect, test } from "bun:test";
import { Cron } from "croner";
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
