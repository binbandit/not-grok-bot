import { describe, expect, test } from "bun:test";
import type { ToolSet } from "ai";
import { asSchema, tool } from "ai";
import { z } from "zod";
import { toolRoleOf, toolsForRole } from "@/agent/tool-sets";

const noop = tool({
  description: "",
  inputSchema: z.object({}),
  execute: () => "",
});
/** A tool set with these names, in this order. */
const named = (...names: string[]): ToolSet =>
  Object.fromEntries(names.map((name) => [name, noop]));
const BASE = named(
  "browser_open",
  "read_file",
  "write_file",
  "edit_file",
  "send_file",
  "run_command",
  "ask_user",
  "request_takeover",
  "remember",
  "create_routine",
  "delete_routine",
  "read_skill",
  "save_skill",
  "message_bot"
);

describe("toolRoleOf", () => {
  const project = { chiefBotId: "chief" };
  test("tells a bot's role from its project and task", () => {
    expect(toolRoleOf({ id: "cos" }, undefined)).toBe("assistant");
    expect(toolRoleOf({ id: "chief" }, project)).toBe("chief");
    expect(toolRoleOf({ id: "watcher" }, project)).toBe("teammate");
    const task = { chiefId: "chief" } as never;
    expect(toolRoleOf({ id: "fix-login", task }, project)).toBe("task");
    expect(toolRoleOf({ id: "modder", workspace: "home" }, undefined)).toBe(
      "modder"
    );
  });
});

describe("toolsForRole", () => {
  const names = (role: Parameters<typeof toolsForRole>[1], skills = 1) =>
    Object.keys(toolsForRole(BASE, role, { skills }));

  test("a task bot reports to its chief, so it has no routines, memory, skills to save or human to ask", () => {
    expect(names("task")).toEqual([
      "browser_open",
      "read_file",
      "write_file",
      "edit_file",
      "run_command",
      "read_skill",
      "message_bot",
    ]);
  });

  test("a teammate reads the checkout and never writes in it", () => {
    const teammate = names("teammate");
    expect(teammate).not.toContain("write_file");
    expect(teammate).not.toContain("edit_file");
    // Its templates ask with ask_user, save with remember and change their own schedule.
    expect(teammate).toContain("ask_user");
    expect(teammate).toContain("remember");
    expect(teammate).toContain("create_routine");
  });

  test("assistants and chiefs keep everything, in the order it came", () => {
    expect(names("assistant")).toEqual(Object.keys(BASE));
    expect(names("chief")).toEqual(Object.keys(BASE));
  });

  test("read_skill comes only once there are skills to read", () => {
    expect(names("assistant", 0)).not.toContain("read_skill");
  });

  test("schemas lose zod's $schema and integer bounds, and still validate with defaults", async () => {
    const [read] = Object.values(
      toolsForRole(
        {
          read_file: tool({
            description: "",
            inputSchema: z.object({
              path: z.string(),
              part: z.number().int().min(1).optional(),
              dir: z.string().default(""),
            }),
            execute: () => "",
          }),
        },
        "assistant",
        { skills: 0 }
      )
    );
    const schema = asSchema(read?.inputSchema);
    expect(await schema.jsonSchema).toEqual({
      type: "object",
      properties: {
        path: { type: "string" },
        part: { type: "integer", minimum: 1 },
        dir: { type: "string", default: "" },
      },
      required: ["path"],
      additionalProperties: false,
    });
    expect(await schema.validate?.({ path: "a.txt" })).toEqual({
      success: true,
      value: { path: "a.txt", dir: "" },
    });
  });
});

test("recall comes only once a bot remembers more than its prompt shows", () => {
  const tools = named("recall");
  expect(
    Object.keys(toolsForRole(tools, "assistant", { skills: 0, memories: 30 }))
  ).toEqual([]);
  expect(
    Object.keys(toolsForRole(tools, "assistant", { skills: 0, memories: 31 }))
  ).toEqual(["recall"]);
});
