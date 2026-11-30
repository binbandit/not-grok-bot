import type {
  BotInfo,
  ChatLine,
  ProjectInfo,
  Reply,
  Status,
} from "@/shared/local-api";

// How ngb's answers read in a terminal, and to agents over MCP (which get the
// same text without color).

/** Dims secondary text in a color terminal; plain text everywhere else. */
export type Style = {
  dim: (text: string) => string;
  bold: (text: string) => string;
};
export const PLAIN: Style = { dim: (text) => text, bold: (text) => text };

export const HELP = `ngb: message your Not Grok Bot teammates from the terminal, scripts and CI.

Usage
  ngb bots                  List your bots and projects
  ngb ask <bot> [message]   Send a message and print the bot's reply
  ngb tell <bot> [message]  Send a message without waiting
  ngb chat <bot>            Show a bot's recent messages
  ngb status                Who's working, and what's waiting on you
  ngb mcp                   Serve the bots to Claude Code, Codex and other agents over MCP

Pipe a message in, or pipe output in under a question:
  gh issue list --label ready | ngb tell "web Chief"
  npm test 2>&1 | ngb ask QA "why does this fail?"

Options
  --json             Print JSON, for scripts
  --timeout <time>   ask: stop waiting after 90s, 10m, 1h… (the bot keeps working)
  --from <name>      ask, tell: where the message says it's from (default: the terminal)
  -n, --limit <n>    chat: how many messages to show (default 20)
  -h, --help         Show this help
  -v, --version      Show the version

Bots match by name, ignoring case, and a project's name reaches its chief.
Not Grok Bot must be open. Everything sent shows in the bot's chat.`;

const pad = (text: string, width: number) =>
  text + " ".repeat(Math.max(0, width - text.length));

function columns(rows: string[][], style: Style) {
  const widths = rows.reduce<number[]>(
    (most, row) => row.map((cell, i) => Math.max(most[i] ?? 0, cell.length)),
    []
  );
  return rows
    .map((row) =>
      row
        .map((cell, i) => {
          const text = i < row.length - 1 ? pad(cell, widths[i] ?? 0) : cell;
          return i === 0 ? style.bold(text) : style.dim(text);
        })
        .join("  ")
        .trimEnd()
    )
    .join("\n");
}

const roleOf = (bot: BotInfo) =>
  bot.kind === "task" ? `Task bot in ${bot.project ?? "a project"}` : bot.role;

/** Bots with their roles; a chief's task bots sit under it. */
export function formatBots(
  { bots, projects }: { bots: BotInfo[]; projects: ProjectInfo[] },
  style: Style
) {
  if (bots.length === 0) {
    return "No bots yet. Make one in Not Grok Bot.";
  }
  const taskBots = bots.filter((bot) => bot.kind === "task");
  const rows = bots
    .filter((bot) => bot.kind !== "task")
    .flatMap((bot) => {
      const own =
        bot.kind === "chief"
          ? taskBots.filter((task) => task.project === bot.project)
          : [];
      return [bot, ...own];
    })
    .map((bot) => [
      bot.kind === "task" ? `  ${bot.name}` : bot.name,
      roleOf(bot),
      bot.working ? "working" : "",
    ]);
  // Task bots whose chief is gone still belong somewhere.
  const listed = new Set(rows.map(([name]) => name?.trim()));
  for (const bot of taskBots.filter((task) => !listed.has(task.name))) {
    rows.push([bot.name, roleOf(bot), bot.working ? "working" : ""]);
  }
  const repos = projects.map((project) =>
    style.dim(`${project.name}: ${project.repoPath}, led by ${project.chief}`)
  );
  return [
    columns(rows, style),
    ...(repos.length > 0 ? ["", ...repos] : []),
  ].join("\n");
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

export function formatStatus(status: Status, style: Style) {
  const lines: string[] = [];
  if (status.working.length > 0) {
    lines.push(
      columns(
        status.working.map(({ bot, where }) => [
          bot,
          where ? `working in ${where}` : "working",
        ]),
        style
      )
    );
  } else {
    lines.push("Nobody is working right now.");
  }
  if (status.waiting.length > 0) {
    lines.push(
      "",
      style.bold("Waiting on you"),
      ...status.waiting.map(({ bot, text }) => `  ${bot} ${text}`)
    );
  }
  if (status.idle.length > 0 && status.working.length > 0) {
    lines.push(
      "",
      style.dim(`${plural(status.idle.length, "other bot", "other bots")} idle`)
    );
  }
  return lines.join("\n");
}

/** "10:02" today, "Nov 24, 10:02" before then. */
export function shortTime(at: number, now: number, timeZone?: string) {
  const sameDay = (a: number, b: number) =>
    new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone }).format(
      a
    ) ===
    new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone }).format(
      b
    );
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay(at, now) ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(at);
}

export function formatChat(
  { bot, lines }: { bot: BotInfo; lines: ChatLine[] },
  style: Style,
  now = Date.now()
) {
  if (lines.length === 0) {
    return `No messages with ${bot.name} yet.`;
  }
  const blocks = lines.map((line) => {
    const when = shortTime(line.at, now);
    if (line.kind === "activity" || line.kind === "error") {
      const who = line.author ? `${line.author} ` : "";
      return style.dim(
        `${when}  ${line.kind === "error" ? "Error: " : ""}${who}${line.text}`
      );
    }
    const from = line.source ? ` · from ${line.source}` : "";
    // Under the message, the way a tapback hangs off its bubble.
    const reactions = line.reactions?.length
      ? `\n${style.dim(line.reactions.map(({ emoji, by }) => `${emoji} ${by}`).join("  "))}`
      : "";
    return `${style.bold(line.author ?? "")}${style.dim(`${from} · ${when}`)}\n${line.text}${reactions}`;
  });
  const footer = bot.working ? ["", style.dim(`${bot.name} is working…`)] : [];
  return [...blocks.join("\n\n").split("\n"), ...footer].join("\n");
}

const LETTERS = "ABCDEFGHIJ";

/**
 * A reply worded for whoever asked. `ok` is false when the bot didn't get to
 * answer: its turn failed or stopped, or the wait ran out.
 */
export function formatReply(
  reply: Reply,
  hint: { chat: string; answer: string }
) {
  const parts = [reply.text.trim()];
  if (reply.reaction) {
    parts.push(`${reply.bot} reacted ${reply.reaction} to your message.`);
  }
  if (reply.files.length > 0) {
    parts.push(reply.files.map((file) => `Sent ${file}`).join("\n"));
  }
  if (reply.question) {
    const options = reply.question.options
      .map((option, i) => `${LETTERS[i]}) ${option}`)
      .join("\n");
    parts.push(
      `${reply.bot} asks: ${reply.question.text}\n${options}\nAnswer in Not Grok Bot, or ${hint.answer}.`
    );
  }
  const text = parts.filter(Boolean).join("\n\n");
  switch (reply.status) {
    case "replied":
    case "asked":
      return {
        ok: true,
        text: text || `${reply.bot} finished without saying anything.`,
      };
    case "failed":
      return {
        ok: false,
        text: [
          text,
          `${reply.bot}'s turn failed: ${reply.error ?? "unknown error"}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      };
    case "stopped":
      return { ok: false, text: `${reply.bot} stopped before answering.` };
    case "timeout":
      return {
        ok: false,
        text: `${reply.bot} is still working on it. The reply will be in its chat: ${hint.chat}.`,
      };
  }
}
