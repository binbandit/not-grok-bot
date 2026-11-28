import { describe, expect, test } from "bun:test";
import type { ProjectRole } from "@/agent/instructions";
import { buildInstructions, turnNote } from "@/agent/instructions";
import type { Bot, Project } from "@/shared/types";

const bot = (id: string, name: string, extra: Partial<Bot> = {}): Bot => ({
  id,
  name,
  role: "",
  instructions: "",
  mark: { color: "green", shape: "circle" },
  connectorIds: [],
  createdAt: 0,
  ...extra,
});

const project: Project = {
  id: "p",
  name: "anvil",
  repoPath: "/repos/anvil",
  baseBranch: "main",
  chiefBotId: "chief",
  notes: "Run bun test.",
  createdAt: 0,
};
const chief = bot("chief", "anvil Chief", { projectId: "p" });
const taskBot = (name: string, status: "working" | "review") =>
  bot(name, name, {
    projectId: "p",
    task: {
      description: `Do ${name}`,
      branch: `ngb/${name}`,
      worktreePath: `/worktrees/${name}`,
      startCommit: "abc",
      chiefId: "chief",
      status,
      prUrl: null,
    },
  });
const chiefRole = (taskBots: Bot[], queued: number): ProjectRole => ({
  kind: "chief",
  project: {
    ...project,
    queue: Array.from({ length: queued }, (_, n) => ({
      id: `q${n}`,
      title: `Queued ${n}`,
      description: `Queued ${n}`,
      queuedAt: 0,
    })),
  },
  taskBots,
});

const instructionsFor = (role: ProjectRole) =>
  buildInstructions({
    bot: chief,
    teammates: [bot("qa", "QA")],
    groupWith: null,
    memories: [],
    routines: [],
    skills: [],
    userName: "Sam",
    workspaceDir: "/repos/anvil",
    sharedDir: "/computer",
    project: role,
    connectorNames: [],
    vision: true,
  });

describe("a chief's prompt", () => {
  test("stays the same as time passes and task bots come and go, so it can be cached", () => {
    const quiet = instructionsFor(chiefRole([], 0));
    const busy = instructionsFor(
      chiefRole(
        [taskBot("fix-login", "working"), taskBot("add-docs", "review")],
        3
      )
    );
    expect(busy).toBe(quiet);
    expect(quiet).not.toContain("fix-login");
  });

  test("each turn's note says the time and where its task bots stand", () => {
    const note = turnNote({
      trigger: '[Task bot add-docs reported "done".]',
      now: new Date(2026, 10, 27, 15, 41),
      project: chiefRole(
        [taskBot("fix-login", "working"), taskBot("add-docs", "review")],
        3
      ),
    });
    expect(note).toStartWith('[Task bot add-docs reported "done".]\n\n[Now: ');
    expect(note).toContain("November 27, 2026");
    expect(note).toContain("3:41 PM");
    expect(note).toContain(
      "Task bots:\n- fix-login: Working\n- add-docs: Ready to merge\n"
    );
    expect(note).toEndWith("3 tasks queued.]");
  });
});

test("a turn nobody started for a reason only notes the time", () => {
  const note = turnNote({
    trigger: null,
    now: new Date(2026, 10, 27, 9, 5),
    project: null,
  });
  expect(note).toStartWith("[Now: ");
  expect(note).toEndWith(").]");
  expect(note).not.toContain("\n");
});

describe("what grows with a bot", () => {
  const grown = buildInstructions({
    bot: chief,
    teammates: Array.from({ length: 40 }, (_, i) => bot(`t${i}`, `Bot ${i}`)),
    groupWith: null,
    memories: Array.from({ length: 100 }, (_, i) => ({
      id: `m${i}`,
      botId: "chief",
      text: `Fact ${i}`,
      createdAt: i,
    })),
    routines: [],
    skills: Array.from({ length: 30 }, (_, i) => ({
      id: `s${i}`,
      name: `Skill ${i}`,
      description: "How to",
      body: "",
      createdAt: 0,
    })),
    userName: "Sam",
    workspaceDir: "/repos/anvil",
    sharedDir: "/computer",
    project: {
      ...chiefRole([], 0),
      project: { ...project, notes: "n".repeat(9000) },
    },
    connectorNames: [],
    vision: true,
  });

  test("shows the newest memories and says where the rest are", () => {
    expect(grown).toContain("- Fact 99");
    expect(grown).toContain("- Fact 70\n");
    expect(grown).not.toContain("- Fact 69\n");
    expect(grown).toContain(
      "(70 older memories aren't shown; recall searches them.)"
    );
  });

  test("lists only so many skills and teammates, and cuts repo notes at their limit", () => {
    expect(grown).toContain("…and 5 more (read_skill lists them all");
    expect(grown).toContain("…and 15 more (message_bot lists everyone");
    expect(grown).not.toContain("n".repeat(6001));
    expect(grown).toContain(
      "…(cut: the chief keeps these under 6000 characters)"
    );
  });
});
