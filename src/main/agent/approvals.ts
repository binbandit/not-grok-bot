import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { waitFor } from "@/agent/waiters";
import { setupTrust } from "@/build-setup";
import type { Chat } from "@/chat";
import { readScripts } from "@/repo-knowledge";
import type { Place } from "@/shared/approval-rules";
import { readsOnly, ruleAllows } from "@/shared/approval-rules";
import type { DevContext } from "@/shared/dev-commands";
import { isRoutineDevCommand } from "@/shared/dev-commands";
import type { ApprovalItem, Bot, Project } from "@/shared/types";
import type { Store } from "@/store";

const APPROVAL_TTL_MS = 10 * 60_000;

export type ApprovalRequest = {
  botId: string;
  conversationId: string;
  signal: AbortSignal;
  tool: string;
  /** Reads after "Allow <bot> to …", e.g. "run a command". */
  title: string;
  detail: string;
  /** The rule "Always allow" saves; omit when the action can't be generalized. */
  rule?: string;
  /** Where a command will run, for reads that name paths. */
  cwd?: string;
};

/**
 * Where a path really leads, symlinks followed. A path that doesn't exist yet
 * is judged by its deepest existing folder; a dangling symlink leads somewhere
 * unknown, so it's null.
 */
function realLocation(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    const dangling = (() => {
      try {
        lstatSync(path);
        return true;
      } catch {
        return false;
      }
    })();
    const parent = dirname(path);
    if (dangling || parent === path) {
      return null;
    }
    const real = realLocation(parent);
    return real === null ? null : join(real, basename(path));
  }
}
const within = (folder: string | null, path: string | null) =>
  folder !== null &&
  path !== null &&
  (path === folder || path.startsWith(folder + sep));

/** Where toolchains get installed. Listing them only shows which versions of which tools are on the Mac. */
const TOOL_FOLDERS = ["/opt/homebrew", "/usr/local", "/usr/bin", "/bin"];
const HOME_TOOL_FOLDERS = [
  ".nvm",
  ".fnm",
  ".volta",
  ".asdf",
  ".pyenv",
  ".rbenv",
  ".nodenv",
  ".rustup/toolchains",
  ".cargo/bin",
  ".bun/bin",
  ".deno/bin",
  ".local/share/mise",
  ".local/share/fnm",
  "Library/Application Support/fnm",
];

/** A command's place: its folder, and where toolchains live, both as they really are. */
export function placeFor(cwd: string): Place {
  const root = realLocation(cwd);
  const home = homedir();
  const tools = [
    ...TOOL_FOLDERS,
    ...HOME_TOOL_FOLDERS.map((folder) => join(home, folder)),
  ].map(realLocation);
  const real = (path: string) => realLocation(resolve(cwd, path));
  return {
    inWorkspace: (path) => within(root, real(path)),
    inToolFolder: (path) => {
      const target = real(path);
      return tools.some((folder) => within(folder, target));
    },
  };
}

/** What the routine policy needs to know about where a project bot's commands run. */
export async function devContext(
  bot: Bot,
  project: Project,
  cwd?: string
): Promise<DevContext> {
  const folder = cwd ?? bot.task?.worktreePath ?? project.repoPath;
  const trust = await setupTrust(folder, bot.task ? project.baseBranch : null);
  return {
    scripts: readScripts(folder),
    setupTrusted: trust.setup,
    hooksTrusted: trust.hooks,
    branch: bot.task?.branch ?? null,
    baseBranch: project.baseBranch,
    place: placeFor(folder),
  };
}

/** The human lets everything run: everywhere, or in this project. */
const allowsAll = (store: Store, project: Project | undefined) =>
  store.settings().commandPolicy === "allow" ||
  project?.commandPolicy === "allow";

/**
 * Whether the app may run a project's own checks in a task's worktree before
 * an auto-merge. Choosing "merge when checks pass" is the human's OK to run
 * the repo's checks whatever the command policy, but they must still be the
 * human's checks: if the task changed the build setup, they wait for the human.
 */
export async function checksRunUnasked(
  store: Store,
  bot: Bot,
  project: Project,
  commands: string[],
  /** Where they'd run, when not the task's worktree (a checkout of the approved commit, say). */
  cwd?: string
): Promise<boolean> {
  if (allowsAll(store, project)) {
    return true;
  }
  const context = await devContext(bot, project, cwd);
  return commands.every((command) => isRoutineDevCommand(command, context));
}

export function createApprovals(store: Store, chat: Chat) {
  /** Rules and project settings apply per project; bots outside projects share one scope. */
  const scopeOf = (botId: string) => store.bots.get(botId)?.projectId ?? null;

  /**
   * Commands run without asking when the human said so for everything, or for
   * this bot's project, or when the project allows routine dev commands and
   * this is one: the repo's own checks, run from where the bot works.
   */
  const commandsAllowed = async (
    botId: string,
    command: string,
    cwd?: string
  ) => {
    const bot = store.bots.get(botId);
    const project = bot?.projectId
      ? store.projects.get(bot.projectId)
      : undefined;
    if (allowsAll(store, project)) {
      return true;
    }
    if (!(bot && project?.commandPolicy === "routine")) {
      return false;
    }
    return isRoutineDevCommand(command, await devContext(bot, project, cwd));
  };

  return {
    /** Resolves true when the action may go ahead. Unanswered requests expire after 10 minutes. */
    async request(request: ApprovalRequest): Promise<boolean> {
      if (
        request.tool === "run_command" &&
        (readsOnly(
          request.detail,
          request.cwd ? placeFor(request.cwd) : undefined
        ) ||
          (await commandsAllowed(request.botId, request.detail, request.cwd)))
      ) {
        return true;
      }
      const scope = scopeOf(request.botId);
      if (
        store.approvalRules.all().some((rule) =>
          ruleAllows(rule, {
            tool: request.tool,
            detail: request.detail,
            scope,
          })
        )
      ) {
        return true;
      }
      const item = chat.post({
        kind: "approval",
        conversationId: request.conversationId,
        botId: request.botId,
        tool: request.tool,
        title: request.title,
        detail: request.detail,
        alwaysLabel: request.rule,
        status: "pending",
      } satisfies Omit<ApprovalItem, "id" | "createdAt">);
      const outcome = await waitFor<"once" | "always" | "deny">(item.id, {
        timeoutMs: APPROVAL_TTL_MS,
        signal: request.signal,
      });
      const decision = outcome.status === "resolved" ? outcome.value : null;
      chat.update({
        ...item,
        status:
          decision === null
            ? "expired"
            : decision === "deny"
              ? "denied"
              : "allowed",
      });
      if (decision === "always" && request.rule) {
        store.approvalRules.put({
          id: randomUUID(),
          tool: request.tool,
          match: request.rule,
          scope,
          createdAt: Date.now(),
        });
      }
      return decision === "once" || decision === "always";
    },
  };
}

export type Approvals = ReturnType<typeof createApprovals>;
