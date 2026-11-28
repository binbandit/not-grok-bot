import { expect, test } from "bun:test";
import { startersFor } from "@/shared/starters";
import { TEAMMATE_TEMPLATES } from "@/shared/teammate-templates";
import { BOT_TEMPLATES } from "@/shared/templates";

const bot = (name: string, extra: { projectId?: string } = {}) => ({
  id: name,
  name,
  ...extra,
});
const project = { chiefBotId: "web Chief", name: "web" };

test("every ready-made bot and repo teammate has starters of its own", () => {
  for (const { name } of BOT_TEMPLATES) {
    expect(startersFor(bot(name), undefined)).not.toEqual(["What can you do?"]);
  }
  for (const { name } of TEAMMATE_TEMPLATES) {
    expect(
      startersFor(bot(`web ${name}`, { projectId: "p" }), project)
    ).not.toEqual(["What can you do?"]);
  }
});

test("a chief gets work to hand over, a task bot nothing, anyone else a question", () => {
  expect(startersFor(bot("web Chief", { projectId: "p" }), project)).toContain(
    "Fix the failing tests"
  );
  expect(
    startersFor(
      {
        ...bot("fix-login", { projectId: "p" }),
        task: {
          description: "Fix the login",
          branch: "ngb/fix-login",
          worktreePath: "",
          startCommit: "",
          chiefId: "web Chief",
          status: "working",
          prUrl: null,
        },
      },
      project
    )
  ).toEqual([]);
  expect(startersFor(bot("Sous Chef"), undefined)).toEqual([
    "What can you do?",
  ]);
});
