import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RepoCommands } from "@/shared/types";

// What the app can tell about a repo by looking: how to test, lint, typecheck
// and build it, and which docs say how to work in it. The chief starts from
// this when it studies a new repo, task bots get it in their instructions, and
// "checks pass" means these commands pass for a repo without CI.

type Runner = "bun" | "npm" | "pnpm" | "yarn";

/** The script names each check goes by, most usual first. */
const SCRIPT_NAMES: Record<keyof RepoCommands, readonly string[]> = {
  test: ["test", "tests"],
  lint: ["lint", "check"],
  typecheck: ["typecheck", "type-check", "types", "tsc"],
  build: ["build"],
};

const LOCKFILES: [string, Runner][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** Files that say how to work in a repo, in the order worth reading. */
const DOCS = [
  "AGENTS.md",
  "CLAUDE.md",
  "README.md",
  "CONTRIBUTING.md",
  ".github/copilot-instructions.md",
];

const PACKAGE_MANAGER = /^(?<runner>bun|npm|pnpm|yarn)@/u;
const MAKE_TARGET = /^(?<target>[\w-]+):/gmu;

/** The commands a package.json's scripts offer, run the way its lockfile says. */
export function commandsFromScripts(
  scripts: Record<string, string>,
  runner: Runner
): RepoCommands {
  const commands: RepoCommands = {};
  for (const [check, names] of Object.entries(SCRIPT_NAMES) as [
    keyof RepoCommands,
    readonly string[],
  ][]) {
    const name = names.find((candidate) => scripts[candidate] !== undefined);
    if (name) {
      commands[check] = `${runner} run ${name}`;
    }
  }
  return commands;
}

const read = (dir: string, file: string) => {
  try {
    return readFileSync(join(dir, file), "utf8");
  } catch {
    return null;
  }
};

/** A folder's package.json scripts, or none. */
export function readScripts(dir: string): Record<string, string> {
  const text = read(dir, "package.json");
  if (!text) {
    return {};
  }
  try {
    const { scripts } = JSON.parse(text) as { scripts?: unknown };
    if (typeof scripts !== "object" || scripts === null) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(scripts).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string"
      )
    );
  } catch {
    return {};
  }
}

function packageRunner(dir: string): Runner {
  const text = read(dir, "package.json") ?? "";
  try {
    const { packageManager } = JSON.parse(text) as { packageManager?: unknown };
    const named =
      typeof packageManager === "string"
        ? PACKAGE_MANAGER.exec(packageManager)?.groups?.runner
        : undefined;
    if (named) {
      return named as Runner;
    }
  } catch {
    // Not JSON; fall back to the lockfile.
  }
  return LOCKFILES.find(([file]) => existsSync(join(dir, file)))?.[1] ?? "npm";
}

/** What a repo's own toolchain offers when it has no package scripts for a check. */
function toolchainCommands(dir: string): RepoCommands {
  if (existsSync(join(dir, "Cargo.toml"))) {
    return {
      test: "cargo test",
      lint: "cargo clippy",
      typecheck: "cargo check",
      build: "cargo build",
    };
  }
  if (existsSync(join(dir, "go.mod"))) {
    return {
      test: "go test ./...",
      lint: "go vet ./...",
      build: "go build ./...",
    };
  }
  if (existsSync(join(dir, "Package.swift"))) {
    return { test: "swift test", build: "swift build" };
  }
  const pyproject = read(dir, "pyproject.toml");
  if (pyproject !== null) {
    return {
      ...(pyproject.includes("pytest") ? { test: "pytest" } : {}),
      ...(pyproject.includes("ruff") ? { lint: "ruff check ." } : {}),
      ...(pyproject.includes("mypy") ? { typecheck: "mypy ." } : {}),
    };
  }
  return {};
}

/** Make targets named like the checks, e.g. `make test`. */
function makeCommands(dir: string): RepoCommands {
  const makefile = read(dir, "Makefile");
  if (!makefile) {
    return {};
  }
  const targets = new Set(
    [...makefile.matchAll(MAKE_TARGET)].map((match) => match.groups?.target)
  );
  const commands: RepoCommands = {};
  for (const [check, names] of Object.entries(SCRIPT_NAMES) as [
    keyof RepoCommands,
    readonly string[],
  ][]) {
    const name = names.find((candidate) => targets.has(candidate));
    if (name) {
      commands[check] = `make ${name}`;
    }
  }
  return commands;
}

export type RepoFacts = { commands: RepoCommands; docs: string[] };

/** Looks over a repo's top level for its check commands and its docs. */
export function readRepoFacts(dir: string): RepoFacts {
  const scripts = readScripts(dir);
  return {
    // Package scripts are how a JS repo wants to be run; a Makefile fills gaps, then the toolchain.
    commands: {
      ...toolchainCommands(dir),
      ...makeCommands(dir),
      ...commandsFromScripts(scripts, packageRunner(dir)),
    },
    docs: DOCS.filter((file) => existsSync(join(dir, file))),
  };
}

/** Whether two folders' Makefile and justfile read the same (or are both missing). */
export function sameBuildFiles(dir: string, trusted: string) {
  return ["Makefile", "justfile", "Justfile"].every(
    (file) => read(dir, file) === read(trusted, file)
  );
}

const CHECK_LABELS: Record<keyof RepoCommands, string> = {
  test: "Test",
  lint: "Lint",
  typecheck: "Typecheck",
  build: "Build",
};

/** The commands as lines for instructions, e.g. "- Test: `bun run test`". */
export const describeCommands = (commands: RepoCommands | undefined) =>
  (Object.keys(CHECK_LABELS) as (keyof RepoCommands)[])
    .filter((check) => commands?.[check])
    .map((check) => `- ${CHECK_LABELS[check]}: \`${commands?.[check]}\``)
    .join("\n");

/**
 * The chief's first turn: study the repo, write down what a new teammate needs
 * to know, then say hello. It's an intro, so the hello is the chief's first word.
 */
export function studyTrigger(repoName: string, facts: RepoFacts) {
  const found = describeCommands(facts.commands);
  return [
    `[You were just added to the team as the chief of ${repoName}. Before you say anything, study the repo so your task bots succeed without the human repeating conventions.`,
    `Read ${facts.docs.length > 0 ? facts.docs.join(", ") : "the README and the top-level files"} and the build files, and work out how to build, test, lint and typecheck it, its layout, and its conventions (commit style, code style, what to never do).`,
    found ? `The app found these commands:\n${found}` : "",
    "Save what a new teammate needs with save_repo_notes: short, specific, commands in backticks. Then say hi in one short message with a line on what you learned, and ask what to start on.]",
  ]
    .filter(Boolean)
    .join("\n");
}
