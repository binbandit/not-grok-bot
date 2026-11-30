import type { JSONSchema7, ToolSet } from "ai";
import { asSchema, jsonSchema } from "ai";
import { PROMPT_LIMITS } from "@/agent/instructions";
import type { Bot, Project } from "@/shared/types";

// Every tool definition rides along with every model call a bot makes, so
// each role gets only the tools its work uses, and their schemas carry
// nothing a model doesn't read.

/** What a bot's work is, as far as its tools go. */
export type ToolRole = "assistant" | "chief" | "task" | "teammate" | "modder";

export function toolRoleOf(
  bot: Pick<Bot, "id" | "task" | "workspace">,
  project: Pick<Project, "chiefBotId"> | undefined
): ToolRole {
  if (bot.workspace === "home") {
    return "modder";
  }
  if (!project) {
    return "assistant";
  }
  if (project.chiefBotId === bot.id) {
    return "chief";
  }
  return bot.task ? "task" : "teammate";
}

/**
 * The app's tools each role never uses. The instructions name a tool only
 * when the bot has it, so nothing here leaves a dangling mention.
 */
const LEFT_OUT: Record<ToolRole, readonly string[]> = {
  assistant: [],
  chief: [],
  // A task bot is temporary and answers to its chief: routines, memories and
  // skills would outlive it, what it learns goes in its report, and it
  // reports blocked instead of asking the human or handing them its screen.
  // Nobody thanks it in a chat of its own, so it never needs to react.
  task: [
    "create_routine",
    "delete_routine",
    "remember",
    "recall",
    "save_skill",
    "ask_user",
    "react",
    "send_file",
    "request_takeover",
  ],
  // A teammate only reads the main checkout and says what it found in chat.
  teammate: ["write_file", "edit_file", "send_file"],
  // The Modder changes the app when asked; schedules and sign-ins aren't its work.
  modder: ["create_routine", "delete_routine", "request_takeover"],
};

/**
 * A bot's tools for its role, with `read_skill` only once there are skills to
 * read and `recall` only once it remembers more than its prompt shows.
 */
export function toolsForRole(
  tools: ToolSet,
  role: ToolRole,
  { skills, memories = 0 }: { skills: number; memories?: number }
): ToolSet {
  const leftOut = new Set(LEFT_OUT[role]);
  if (skills === 0) {
    leftOut.add("read_skill");
  }
  if (memories <= PROMPT_LIMITS.memories) {
    leftOut.add("recall");
  }
  // Kept in the order they came: tool definitions open the cached prefix of every call.
  return Object.fromEntries(
    Object.entries(tools)
      .filter(([name]) => !leftOut.has(name))
      .map(([name, tool]) => [name, { ...tool, inputSchema: lean(tool) }])
  );
}

/**
 * Zod writes a `$schema` URL on every tool and a ±2^53 bound on every integer:
 * a few dozen tokens per tool that no model reads.
 */
const isNoise = (key: string, value: unknown) =>
  key === "$schema" ||
  (key === "maximum" && value === Number.MAX_SAFE_INTEGER) ||
  (key === "minimum" && value === Number.MIN_SAFE_INTEGER);

function withoutNoise(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutNoise);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, inner]) => !isNoise(key, inner))
      .map(([key, inner]) => [key, withoutNoise(inner)])
  );
}

/** A JSON Schema minus the noise; only keys go, so it's still the same schema. */
const leanJson = (json: JSONSchema7) => withoutNoise(json) as JSONSchema7;

const isPromiseLike = <T>(value: T | PromiseLike<T>): value is PromiseLike<T> =>
  typeof (value as PromiseLike<T>).then === "function";

/** A tool's input schema as it was, validation and all, minus the noise. Worked out when first sent. */
function lean(tool: ToolSet[string]) {
  const schema = asSchema(tool.inputSchema);
  return jsonSchema(
    () => {
      const json = schema.jsonSchema;
      return isPromiseLike(json)
        ? Promise.resolve(json).then(leanJson)
        : leanJson(json);
    },
    schema.validate ? { validate: schema.validate } : {}
  );
}
