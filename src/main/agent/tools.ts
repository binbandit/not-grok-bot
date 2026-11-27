import { randomUUID } from "node:crypto";
import { isAbsolute, relative } from "node:path";
import type { ToolSet } from "ai";
import { tool } from "ai";
import { Cron } from "croner";
import { z } from "zod";
import { waitFor } from "@/agent/waiters";
import { formatSnapshot } from "@/computer/page-script";
import { redact } from "@/redact";
import { watchCommands, watchProblem } from "@/routine-watch";
import type { Services } from "@/services";
import { commandRuleFor } from "@/shared/approval-rules";
import type { Bot, EventIcon } from "@/shared/types";

/** How a message to a teammate went: answered, or (with a note for the sender) queued or refused. */
export type Delegated =
  | { status: "replied"; reply: string }
  | { status: "queued" | "refused"; note: string };

export type Run = {
  bot: Bot;
  conversationId: string;
  signal: AbortSignal;
  vision: boolean;
  /** Bots waiting on this one's reply (they asked it for something). */
  waitingOnMe: string[];
  /** Hands a message to a teammate and resolves with their reply. */
  delegate: (to: Bot, message: string) => Promise<Delegated>;
  /** Notes that this task bot reported to its chief during the turn. */
  markReported: () => void;
  /** Starts another bot's turn in its own chat without waiting for it. */
  wake: (botId: string, trigger: string) => void;
};

const COMMAND_TIMEOUT_MS = 120_000;
const DRAFT_NOTE =
  " It's a draft: nothing of it runs or shows until the human approves it. When the change is complete, call load_mod.";
const TAKEOVER_TTL_MS = 15 * 60_000;
/** About 6K tokens: a read stays in the turn's context for every step after it. */
const FILE_READ_LIMIT = 24_000;
/** A command's output the model sees; the rest of the middle is cut. */
const COMMAND_OUTPUT_LIMIT = 12_000;
/** Entries a folder listing shows before it says how many more there are. */
const LIST_LIMIT = 300;

const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

const OPTION_LETTER = /^\s*\(?[A-Ja-j1-9]\s*[).:\]-]\s+/u;
const LEADING_AT = /^@/u;

/** Models sometimes letter their own options ("A) Vegetarian"); the card already does. */
export const stripOptionLetter = (option: string) =>
  option.replace(OPTION_LETTER, "").trim() || option;

/**
 * Long output cut in the middle: a quarter of the limit from its start (what
 * ran) and the rest from its end, where test failures and summaries are.
 */
export function clipMiddle(text: string, limit: number) {
  if (text.length <= limit) {
    return text;
  }
  const head = Math.floor(limit / 4);
  const tail = limit - head;
  return `${text.slice(0, head)}\n…(${text.length - limit} characters cut from the middle)…\n${text.slice(-tail)}`;
}

/**
 * Up to `limit` characters of a file's lines from `from` (1-based), cut at a
 * line, and which lines those are so the rest can be read next.
 */
export function readLines(text: string, from: number, limit: number) {
  const lines = text.split("\n");
  const first = Math.min(Math.max(from, 1), lines.length);
  // `last` is 1-based and inclusive, so lines[last] is the next one.
  let last = first;
  let size = lines[first - 1]?.length ?? 0;
  while (
    last < lines.length &&
    size + 1 + (lines[last]?.length ?? 0) <= limit
  ) {
    size += 1 + (lines[last]?.length ?? 0);
    last += 1;
  }
  // A single line longer than the limit is cut, so reading still moves on.
  const shown = lines.slice(first - 1, last).join("\n");
  return {
    text: shown.length > limit ? `${shown.slice(0, limit)}…` : shown,
    first,
    last,
    total: lines.length,
  };
}

export function createTools(services: Services, run: Run): ToolSet {
  const { store, chat, screens } = services;
  const { bot, conversationId, signal } = run;
  // Mod code and theme.css are drafts here (or off limits), so no bot can change what runs without the human.
  const workspace = services.mods.filesFor(services.workspaceFor(bot));

  const event = (
    icon: EventIcon,
    text: string,
    extra: { detail?: string; targetBotId?: string } = {}
  ) =>
    chat.post({
      kind: "event",
      conversationId,
      botId: bot.id,
      icon,
      text,
      ...extra,
    });
  const page = async () => formatSnapshot(await screens.snapshot(bot.id));
  const teammates = () =>
    store.bots.all().filter((other) => other.id !== bot.id);

  const browser: ToolSet = {
    browser_open: tool({
      description:
        "Open a URL on your browser screen and return a snapshot of the page.",
      inputSchema: z.object({
        url: z.string().describe("A full URL, or words to search the web for"),
      }),
      execute: async ({ url }) => {
        await screens.navigate(bot.id, url);
        event("browser", `Opened ${hostOf(screens.info(bot.id).url || url)}`);
        return page();
      },
    }),
    browser_snapshot: tool({
      description:
        "Read the current page: its text and the interactive elements with their refs.",
      inputSchema: z.object({}),
      execute: () => page(),
    }),
    browser_click: tool({
      description:
        "Click an element by its ref from the latest snapshot. Returns the updated page.",
      inputSchema: z.object({
        ref: z.string().describe("Element ref, e.g. e12"),
      }),
      execute: async ({ ref }) => {
        await screens.click(bot.id, ref);
        return page();
      },
    }),
    browser_type: tool({
      description:
        "Replace the contents of a text field with text. Set submit to press Enter afterwards.",
      inputSchema: z.object({
        ref: z.string(),
        text: z.string(),
        submit: z.boolean().default(false),
      }),
      execute: async ({ ref, text, submit }) => {
        await screens.type(bot.id, ref, text, submit);
        return page();
      },
    }),
    browser_press: tool({
      description:
        "Press a key on the page, e.g. Enter, Tab, Escape, ArrowDown.",
      inputSchema: z.object({ key: z.string() }),
      execute: async ({ key }) => {
        await screens.press(bot.id, key);
        return page();
      },
    }),
    browser_scroll: tool({
      description: "Scroll the page up or down by most of a screen.",
      inputSchema: z.object({ direction: z.enum(["up", "down"]) }),
      execute: async ({ direction }) => {
        await screens.scroll(bot.id, direction);
        return page();
      },
    }),
    browser_back: tool({
      description: "Go back to the previous page.",
      inputSchema: z.object({}),
      execute: async () => {
        await screens.back(bot.id);
        return page();
      },
    }),
  };

  if (run.vision) {
    browser.browser_screenshot = tool({
      description: "Look at your browser screen as an image.",
      inputSchema: z.object({}),
      // Base64 JPEG, or "" when the screen hasn't painted yet.
      execute: async () =>
        (await screens.screenshot(bot.id))?.toString("base64") ?? "",
      toModelOutput: ({ output }) =>
        output
          ? {
              type: "content",
              value: [
                {
                  type: "file",
                  mediaType: "image/jpeg",
                  data: { type: "data", data: output },
                },
              ],
            }
          : {
              type: "error-text",
              value: "The screen has nothing to show yet.",
            },
    });
  }

  // Bots write only in their own folder; they can also read the shared computer (uploads, downloads).
  const readable = (path: string) =>
    isAbsolute(path) && services.workspace.contains(path)
      ? services.workspace
      : workspace;
  const shown = (absolute: string) => relative(workspace.root, absolute) || ".";

  const files: ToolSet = {
    list_files: tool({
      description:
        "List files in a folder of your workspace (default: its root).",
      inputSchema: z.object({ dir: z.string().default("") }),
      execute: async ({ dir }) => {
        const entries = await readable(dir).list(dir);
        const more = entries.length - LIST_LIMIT;
        return entries.length === 0
          ? "(empty)"
          : [
              ...entries
                .slice(0, LIST_LIMIT)
                .map(
                  (entry) =>
                    `${entry.dir ? "📁" : "📄"} ${shown(entry.path)}${entry.dir ? "/" : ` (${entry.size} bytes)`}`
                ),
              ...(more > 0 ? [`…and ${more} more`] : []),
            ].join("\n");
      },
    }),
    read_file: tool({
      description:
        "Read a text file from your workspace (or an absolute path the human attached). A long file comes in parts.",
      inputSchema: z.object({
        path: z.string(),
        from_line: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Where to start, for the next part of a long file"),
      }),
      execute: async ({ path, from_line = 1 }) => {
        const file = await readable(path).read(path);
        if (file.kind === "text") {
          const part = readLines(file.text, from_line, FILE_READ_LIMIT);
          const rest =
            part.last < part.total
              ? `\n…(lines ${part.first}-${part.last} of ${part.total}; read_file with from_line ${part.last + 1} for more)`
              : "";
          return file.truncated && !rest
            ? `${part.text}\n…(the file is larger; only its start was read)`
            : `${part.text}${rest}`;
        }
        return file.kind === "image"
          ? `${path} is an image (${file.mediaType}).`
          : `${path} is a binary file.`;
      },
    }),
    write_file: tool({
      description:
        "Create or overwrite a text file in your workspace. Folders are created as needed.",
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path, content }) => {
        const file = await workspace.write(path, content);
        event(
          "file",
          `${file.draft ? "Drafted" : "Saved"} ${shown(file.path)}`
        );
        return `${file.draft ? "Drafted" : "Saved"} ${shown(file.path)} (${file.size} bytes).${file.draft ? DRAFT_NOTE : ""}`;
      },
    }),
    edit_file: tool({
      description:
        "Replace one exact snippet in a text file. old_text must appear exactly once; include enough surrounding lines to make it unique.",
      inputSchema: z.object({
        path: z.string(),
        old_text: z.string(),
        new_text: z.string(),
      }),
      execute: async ({ path, old_text, new_text }) => {
        const result = await workspace.edit(path, old_text, new_text);
        if (!result.ok) {
          return result.reason;
        }
        event(
          "file",
          `${result.file.draft ? "Drafted" : "Edited"} ${shown(result.file.path)}`
        );
        return `Edited ${shown(result.file.path)}.${result.file.draft ? DRAFT_NOTE : ""}`;
      },
    }),
    send_file: tool({
      description: "Share a file in the chat so the human can open it.",
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        const file = await readable(path).ref(path);
        chat.post({ kind: "file", conversationId, botId: bot.id, file });
        return `Shared ${file.name}.`;
      },
    }),
  };

  const human: ToolSet = {
    run_command: tool({
      description:
        "Run one zsh command on the human's Mac, in your workspace folder. Returns its output (the middle of a long one is cut) and exit code. One command per call, never chained with && or ;, so the human's \"Always allow\" rules apply.",
      inputSchema: z.object({
        command: z.string(),
        timeout_seconds: z.number().int().min(1).max(600).optional(),
      }),
      execute: async ({ command, timeout_seconds }) => {
        const allowed = await services.approvals.request({
          botId: bot.id,
          conversationId,
          signal,
          tool: "run_command",
          title: "run a command",
          detail: command,
          rule: commandRuleFor(command),
          cwd: workspace.root,
        });
        if (!allowed) {
          return "The human did not approve this command. Don't retry it; find another way or ask them.";
        }
        // A rule allows without waiting, so a Stop that came first is checked here.
        signal.throwIfAborted();
        // The chat keeps this line, so it shows the command with credentials masked.
        const masked = redact(command);
        event(
          "terminal",
          `Ran ${masked.length > 60 ? `${masked.slice(0, 57)}…` : masked}`
        );
        const result = await services.terminal.run(bot.id, command, {
          cwd: workspace.root,
          timeoutMs: (timeout_seconds ?? 0) * 1000 || COMMAND_TIMEOUT_MS,
          signal,
        });
        const status = result.timedOut
          ? "timed out"
          : `exit code ${result.exitCode}`;
        return `${clipMiddle(result.output.trim() || "(no output)", COMMAND_OUTPUT_LIMIT)}\n[${status}]`;
      },
    }),
    ask_user: tool({
      description:
        "Ask the human to pick one of 2-5 short options, shown as lettered choices. Then stop: their answer comes as a new message.",
      inputSchema: z.object({
        question: z.string(),
        options: z
          .array(z.string())
          .min(2)
          .max(5)
          .describe("Short labels; the app adds the letters"),
      }),
      execute: ({ question, options }) => {
        chat.post({
          kind: "choice",
          conversationId,
          botId: bot.id,
          question,
          options: options.map(stripOptionLetter),
          answer: null,
        });
        return "Question posted. End your turn now; their answer will arrive as a new message.";
      },
    }),
    request_takeover: tool({
      description:
        "Hand your browser screen to the human for a step only they should do (signing in, 2FA, CAPTCHAs, payments). Waits until they hand it back.",
      inputSchema: z.object({
        reason: z
          .string()
          .describe('What they need to do, e.g. "Sign in to Zendesk"'),
      }),
      execute: async ({ reason }) => {
        const item = chat.post({
          kind: "takeover",
          conversationId,
          botId: bot.id,
          reason,
          status: "pending",
        });
        services.emit("openComputer", { botId: bot.id });
        const outcome = await waitFor<true>(item.id, {
          timeoutMs: TAKEOVER_TTL_MS,
          signal,
        });
        if (outcome.status === "aborted") {
          // Don't leave a live card, or the human holding the screen, after a Stop.
          chat.update({ ...item, status: "expired" });
          try {
            screens.setControl(bot.id, "bot");
          } catch {
            // The computer is shutting down.
          }
          return "Stopped.";
        }
        const done = outcome.status === "resolved";
        chat.update({ ...item, status: done ? "done" : "expired" });
        screens.setControl(bot.id, "bot");
        return done
          ? `The human finished: ${reason}. The screen is yours again.`
          : "The human didn't take over in time.";
      },
    }),
  };

  const memory: ToolSet = {
    remember: tool({
      description:
        "Save a durable fact or preference to your memory. Keep it to one short sentence.",
      inputSchema: z.object({ fact: z.string() }),
      execute: ({ fact }) => {
        store.memories.put({
          id: randomUUID(),
          botId: bot.id,
          text: fact,
          createdAt: Date.now(),
        });
        event("memory", "Saved to memory", { detail: fact });
        return "Saved.";
      },
    }),
    create_routine: tool({
      description:
        "Schedule work you will do on your own. The cron expression has 5 fields (minute hour day month weekday) in local time, e.g. '41 8 * * 0' for Sundays at 8:41.",
      inputSchema: z.object({
        name: z.string().describe('Short name, e.g. "Weekly meal prep"'),
        cron: z.string(),
        instructions: z
          .string()
          .describe("What to do on each run, written to your future self"),
        // Every turn pays for these words, so they're few.
        watch: z
          .array(z.string())
          .optional()
          .describe(
            "Read-only commands (no pipes) whose output changes only on news, e.g. gh pr list --json number,headRefOid. You're woken only when it changes. [] removes it."
          ),
        light: z
          .boolean()
          .optional()
          .describe("Cheaper model at low effort, for quick checks."),
      }),
      execute: ({ name, cron, instructions, watch, light }) => {
        new Cron(cron, { paused: true }).stop();
        const commands = watch && watchCommands(watch);
        const problem = commands && watchProblem(commands, workspace.root);
        if (problem) {
          return `Not saved: ${problem}`;
        }
        // Asking twice for the same routine updates it rather than doubling it.
        const existing = store.routines
          .all()
          .find(
            (routine) =>
              routine.botId === bot.id &&
              routine.name.toLowerCase() === name.toLowerCase()
          );
        const kept = commands ?? existing?.watch;
        store.routines.put({
          // Its notes and what it last saw stay, and so do a watch and model choice not asked about.
          ...existing,
          id: existing?.id ?? randomUUID(),
          botId: bot.id,
          name,
          cron,
          instructions,
          enabled: true,
          lastRunAt: existing?.lastRunAt ?? null,
          createdAt: existing?.createdAt ?? Date.now(),
          watch: kept?.length ? kept : undefined,
          light: light ?? existing?.light,
        });
        services.syncRoutines();
        event("routine", `${existing ? "Updated" : "New"} routine "${name}"`);
        return `Routine "${name}" ${existing ? "updated" : "scheduled"} (${cron}).`;
      },
    }),
    delete_routine: tool({
      description: "Delete one of your routines by name.",
      inputSchema: z.object({ name: z.string() }),
      execute: ({ name }) => {
        const routine = store.routines
          .all()
          .find(
            (candidate) =>
              candidate.botId === bot.id &&
              candidate.name.toLowerCase() === name.toLowerCase()
          );
        if (!routine) {
          return `You have no routine named "${name}".`;
        }
        store.routines.delete(routine.id);
        services.syncRoutines();
        event("routine", `Deleted routine "${routine.name}"`);
        return "Deleted.";
      },
    }),
    read_skill: tool({
      description: "Load a saved skill's step-by-step instructions.",
      inputSchema: z.object({ name: z.string() }),
      execute: ({ name }) => {
        const skill = store.skills
          .all()
          .find(
            (candidate) => candidate.name.toLowerCase() === name.toLowerCase()
          );
        return skill ? skill.body : `No skill named "${name}".`;
      },
    }),
    save_skill: tool({
      description:
        "Save a reusable how-to (a skill) that any teammate can load later.",
      inputSchema: z.object({
        name: z.string(),
        description: z.string(),
        body: z.string(),
      }),
      execute: ({ name, description, body }) => {
        const existing = store.skills
          .all()
          .find((skill) => skill.name.toLowerCase() === name.toLowerCase());
        store.skills.put({
          id: existing?.id ?? randomUUID(),
          name,
          description,
          body,
          createdAt: existing?.createdAt ?? Date.now(),
        });
        event("skill", `Saved skill "${name}"`);
        return "Saved.";
      },
    }),
  };

  const team: ToolSet = {
    message_bot: tool({
      description:
        "Send a teammate a message and wait for their reply. Hand over only the part that is theirs; keep doing your own part.",
      inputSchema: z.object({
        to: z.string().describe("The teammate's name"),
        message: z.string(),
      }),
      execute: async ({ to, message }) => {
        const name = to.replace(LEADING_AT, "").trim().toLowerCase();
        const target = teammates().find(
          (other) => other.name.toLowerCase() === name
        );
        if (!target) {
          return `There is no teammate named "${to}". Teammates: ${
            teammates()
              .map((other) => other.name)
              .join(", ") || "none"
          }.`;
        }
        const here = store.conversations.get(conversationId);
        if (here?.kind === "group" && here.botIds.includes(target.id)) {
          return `${target.name} is in this group chat. @mention them in your reply instead of messaging them privately.`;
        }
        if (run.waitingOnMe.includes(target.id)) {
          return `${target.name} is waiting on your reply. Do the work yourself and answer them in your reply instead of messaging them.`;
        }
        event("message-out", `Messaged ${target.name}`, {
          detail: message,
          targetBotId: target.id,
        });
        // A task bot messaging its chief has reported, so its turn's end isn't relayed again.
        if (bot.task?.chiefId === target.id) {
          run.markReported();
        }
        const result = await run.delegate(target, message);
        if (result.status !== "replied") {
          return result.note;
        }
        event("message-in", `Message from ${target.name}`, {
          detail: result.reply,
          targetBotId: target.id,
        });
        return result.reply || `${target.name} didn't reply.`;
      },
    }),
  };

  return { ...browser, ...files, ...human, ...memory, ...team };
}
