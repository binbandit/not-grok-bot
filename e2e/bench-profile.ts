import { DatabaseSync } from "node:sqlite";
import type {
  Bot,
  Conversation,
  EventIcon,
  Item,
  MarkColor,
  MarkShape,
  Project,
} from "../src/shared/types";

// A heavy profile for the UI benchmark (ui.bench.ts): the team a power user
// leads, written straight into the app's database while it's closed. The app
// made the tables on its first run, so this only adds rows.

const COLORS: MarkColor[] = [
  "blue",
  "green",
  "purple",
  "orange",
  "teal",
  "pink",
  "red",
  "amber",
  "brown",
  "gray",
  "black",
];
const SHAPES: MarkShape[] = [
  "circle",
  "blob",
  "square",
  "pill",
  "triangle",
  "hexagon",
  "cloud",
  "drop",
];
const NAMES = [
  "Atlas",
  "Nova",
  "Orion",
  "Vega",
  "Lyra",
  "Juno",
  "Iris",
  "Echo",
  "Sage",
  "Pixel",
  "Bolt",
  "Quill",
  "Ember",
  "Flint",
  "Hazel",
  "Indigo",
  "Jasper",
  "Kestrel",
  "Lumen",
  "Maple",
];
const ROLES = [
  "Reviews pull requests",
  "Watches CI",
  "Triages issues",
  "Keeps dependencies fresh",
  "Writes release notes",
  "Answers support",
  "Tracks flaky tests",
  "Plans sprints",
];
const ACTIVITY: EventIcon[] = ["terminal", "browser", "file"];

/** The long chats: one opens at launch, the other is opened cold. */
export const LONG_CHATS = ["Atlas", "Nova"] as const;
export const LONG_CHAT_ITEMS = 2000;
export const BOT_COUNT = 40;
export const PROJECT_COUNT = 8;
export const TASKS_PER_PROJECT = 15;
const SMALL_CHAT_ITEMS = 24;

/** A small deterministic generator (Park and Miller's), so every run seeds the same profile. */
function random(seed: number) {
  const MODULUS = 2_147_483_647;
  let state = seed;
  return () => {
    state = (state * 16_807) % MODULUS;
    return (state - 1) / (MODULUS - 1);
  };
}

/** A bot's answer in the shapes bots really write: prose, lists, code and tables. */
function botMarkdown(n: number, pick: () => number) {
  const file = `src/feature-${n % 97}.ts`;
  switch (Math.floor(pick() * 6)) {
    case 0:
      return "Done. The tests pass now.";
    case 1:
      return `I looked at \`${file}\` and the **retry loop** never resets its counter, so the second request always gives up early. I moved the reset into the success path and added a test for it.`;
    case 2:
      return `Here's where things stand:\n\n- **Merged**: the parser fix (#${1000 + n})\n- **In review**: the cache change, waiting on CI\n- **Blocked**: the migration needs your call on the column name\n\nNothing else is waiting on you.`;
    case 3:
      return `The fix is small:\n\n\`\`\`ts\nexport function retry<T>(run: () => Promise<T>, attempts = 3) {\n  let left = attempts;\n  const next = async (): Promise<T> => {\n    try {\n      return await run();\n    } catch (error) {\n      left -= 1;\n      if (left === 0) {\n        throw error;\n      }\n      return next();\n    }\n  };\n  return next();\n}\n\`\`\`\n\nRun \`bun test ${file}\` to see it.`;
    case 4:
      return "| Check | Before | After |\n| --- | --- | --- |\n| Lint | 3 errors | clean |\n| Types | 12 errors | clean |\n| Tests | 4 failing | all pass |\n\nThe slowest test went from **2.4 s** to **0.3 s**.";
    default:
      return `## Plan for #${2000 + n}\n\n1. Reproduce it end to end\n2. Fix the root cause in \`${file}\`\n3. Add a focused test\n\n> The flaky part is the timer, not the network.\n\n\`\`\`sh\ngit checkout -b fix/${n}\nbun test --watch\n\`\`\``;
  }
}

const USER_LINES = [
  "Can you look at the failing build on main?",
  "Ship it once CI is green.",
  "What changed since yesterday?",
  "Hold off on the migration, I want to read it first.",
  "Run the tests again with the cache cleared.",
  "Why is the login test flaky?",
];

/** A long, varied chat: what a few weeks with a busy teammate look like. */
function longChat(
  conversationId: string,
  botId: string,
  otherBotId: string,
  count: number,
  start: number,
  pick: () => number
): Item[] {
  const items: Item[] = [];
  let at = start;
  for (let n = 0; n < count; n++) {
    // Mostly a few seconds apart, sometimes a new session (and a time separator).
    at += pick() < 0.04 ? 3_600_000 : 5000 + Math.floor(pick() * 60_000);
    const id = `${conversationId}-${n}`;
    const base = { id, conversationId, createdAt: at };
    const roll = pick();
    // The last item is a bot message the benchmark waits for.
    if (n === count - 1 || roll < 0.36) {
      items.push({ ...base, kind: "bot", botId, text: botMarkdown(n, pick) });
    } else if (roll < 0.6) {
      items.push({
        ...base,
        kind: "user",
        text: USER_LINES[n % USER_LINES.length] ?? "",
        attachments: [],
      });
    } else if (roll < 0.82) {
      const icon = ACTIVITY[n % ACTIVITY.length] ?? "terminal";
      items.push({
        ...base,
        kind: "event",
        botId,
        icon,
        text: icon === "terminal" ? `Ran bun test (${n})` : `Opened page ${n}`,
      });
    } else if (roll < 0.87) {
      items.push({
        ...base,
        kind: "thoughts",
        botId,
        text: "**Checking the logs**\n\nThe timeout only shows up when the cache is cold, so the fix belongs in the warm-up step.",
        durationMs: 4200,
      });
    } else if (roll < 0.91) {
      items.push({
        ...base,
        kind: "approval",
        botId,
        tool: "run_command",
        title: "run a command",
        detail: `git push origin fix/${n}`,
        alwaysLabel: "git push",
        status: n % 3 === 0 ? "denied" : "allowed",
      });
    } else if (roll < 0.95) {
      items.push({
        ...base,
        kind: "event",
        botId,
        icon: "message-out",
        text: "Messaged",
        targetBotId: otherBotId,
      });
    } else if (roll < 0.97) {
      items.push({
        ...base,
        kind: "choice",
        botId,
        question: "Which branch should the fix go to?",
        options: ["main", "release/2.4", "Both"],
        answer: n % 3,
      });
    } else {
      items.push({
        ...base,
        kind: "event",
        botId,
        icon: "git",
        text: `Opened pull request #${3000 + n}`,
      });
    }
  }
  return items;
}

function shortChat(
  conversationId: string,
  botId: string,
  start: number,
  pick: () => number
): Item[] {
  return Array.from({ length: SMALL_CHAT_ITEMS }, (_, n): Item => {
    const base = {
      id: `${conversationId}-${n}`,
      conversationId,
      createdAt: start + n * 30_000,
    };
    // Ends on the bot's message, which the benchmark waits for.
    return n % 2 === 1 || n === SMALL_CHAT_ITEMS - 1
      ? { ...base, kind: "bot", botId, text: botMarkdown(n, pick) }
      : {
          ...base,
          kind: "user",
          text: USER_LINES[n % USER_LINES.length] ?? "",
          attachments: [],
        };
  });
}

type BenchChat = {
  id: string;
  /** The chat's last message, which shows once the chat is on screen. */
  lastItemId: string;
  /** A bubble about 300 messages up, well into the history. */
  olderItemId: string;
  name: string;
};

export type BenchProfile = {
  /** Chats to hop between, most recent first. */
  chats: BenchChat[];
  longChats: BenchChat[];
  /** Ordinary bots' chats to stream in, the open long chat's first; the benchmark takes as many as it streams. */
  streamers: string[];
};

/**
 * When the seeded team's latest messages were written: a fixed moment, so
 * screenshots taken with the window's clock set to it show the same times
 * whenever the benchmark runs.
 */
export const SEEDED_AT = new Date(2026, 10, 26, 15, 0).getTime();

/**
 * Adds 40 bots, 8 projects of a chief and 15 task bots each, two group chats
 * and two 2,000-message chats to the database at `file`, the newest at
 * SEEDED_AT, and moves the chats already there back a couple of days so
 * Atlas's is the one the app opens. `repos` are the projects' git repos.
 */
export function seedProfile(file: string, repos: string[]): BenchProfile {
  const pick = random(42);
  const db = new DatabaseSync(file);
  const putDoc = db.prepare(
    "INSERT INTO docs (collection, id, data) VALUES (?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data"
  );
  const putItem = db.prepare(
    "INSERT INTO items (id, conversation_id, created_at, data) VALUES (?, ?, ?, ?)"
  );
  const now = SEEDED_AT;
  const start = now - 30 * 86_400_000;
  const mark = (n: number) => ({
    color: COLORS[n % COLORS.length] ?? "blue",
    shape: SHAPES[(n * 3) % SHAPES.length] ?? "circle",
  });
  const bots: Bot[] = [];
  const conversations: Conversation[] = [];
  const items: Item[] = [];
  const direct = (bot: Bot, updatedAt: number, preview: string) => {
    const conversation: Conversation = {
      id: `dm:${bot.id}`,
      kind: "direct",
      name: null,
      botIds: [bot.id],
      pinned: false,
      unread: updatedAt % 3 === 0,
      preview,
      updatedAt,
    };
    conversations.push(conversation);
    return conversation;
  };

  for (let n = 0; n < BOT_COUNT; n++) {
    const name =
      n < NAMES.length ? (NAMES[n] ?? "") : `${NAMES[n % NAMES.length]} ${n}`;
    bots.push({
      id: `bench-bot-${n}`,
      name,
      role: ROLES[n % ROLES.length] ?? "",
      instructions: `You are ${name}.`,
      mark: mark(n),
      connectorIds: [],
      createdAt: start + n,
    });
  }
  const chats: BenchProfile["chats"] = [];
  const longChats: BenchProfile["longChats"] = [];
  bots.forEach((bot, n) => {
    const isLong = (LONG_CHATS as readonly string[]).includes(bot.name);
    // Atlas is the newest chat, so the app opens it at launch.
    const updatedAt =
      isLong && bot.name === "Atlas" ? now : now - (n + 1) * 600_000;
    const conversation = direct(bot, updatedAt, "Done. The tests pass now.");
    const chatItems = isLong
      ? longChat(
          conversation.id,
          bot.id,
          bots[(n + 5) % bots.length]?.id ?? bot.id,
          LONG_CHAT_ITEMS,
          updatedAt - LONG_CHAT_ITEMS * 40_000,
          pick
        )
      : shortChat(
          conversation.id,
          bot.id,
          updatedAt - SMALL_CHAT_ITEMS * 30_000,
          pick
        );
    items.push(...chatItems);
    const entry = {
      id: conversation.id,
      lastItemId: chatItems.at(-1)?.id ?? "",
      olderItemId:
        chatItems
          .slice(0, -300)
          .findLast((item) => item.kind === "bot" || item.kind === "user")
          ?.id ?? "",
      name: bot.name,
    };
    (isLong ? longChats : chats).push(entry);
  });
  // Pinned chats and groups, as a team this size has.
  for (const conversation of conversations.slice(2, 5)) {
    conversation.pinned = true;
    conversation.pinnedAt = conversation.updatedAt;
  }
  for (let g = 0; g < 2; g++) {
    conversations.push({
      id: `bench-group-${g}`,
      kind: "group",
      name: g === 0 ? "Release crew" : null,
      botIds: bots.slice(6 + g * 3, 9 + g * 3).map(({ id }) => id),
      pinned: false,
      unread: false,
      preview: "Shipping at 4",
      updatedAt: now - (g + 3) * 900_000,
    });
  }

  const projects: Project[] = repos
    .slice(0, PROJECT_COUNT)
    .map((repoPath, p) => {
      const projectId = `bench-project-${p}`;
      const chief: Bot = {
        id: `bench-chief-${p}`,
        name: `repo-${p} Chief`,
        role: "Chief",
        instructions: "You lead this repo.",
        mark: mark(p + 7),
        connectorIds: [],
        createdAt: start,
        projectId,
      };
      bots.push(chief);
      const chiefChat = direct(
        chief,
        now - p * 300_000,
        "3 shipped, 2 ready for you"
      );
      items.push(...shortChat(chiefChat.id, chief.id, start + p * 1000, pick));
      for (let t = 0; t < TASKS_PER_PROJECT; t++) {
        const status =
          (["working", "review", "blocked"] as const)[t % 3] ?? "working";
        const slug = `task-${p}-${t}`;
        const taskBot: Bot = {
          id: `bench-task-${p}-${t}`,
          name: slug,
          role: "Task",
          instructions: "",
          mark: mark(p * TASKS_PER_PROJECT + t),
          connectorIds: [],
          createdAt: start + t,
          projectId,
          task: {
            description: `Fix issue #${p * 100 + t}`,
            title: `Fix issue #${p * 100 + t}`,
            branch: `ngb/${slug}`,
            worktreePath: `${repoPath}-worktrees/${slug}`,
            startCommit: "0000000",
            chiefId: chief.id,
            status,
            prUrl: null,
            ...(status === "blocked"
              ? { blocker: "Needs a decision on the API" }
              : {}),
            ...(status === "review"
              ? {
                  review: {
                    risk: "low",
                    reason: "Small and tested",
                    at: now,
                    sha: "0000000",
                  },
                }
              : {}),
          },
        };
        bots.push(taskBot);
        const taskChat = direct(
          taskBot,
          now - (p * 20 + t) * 60_000,
          "Committed the fix"
        );
        items.push(
          ...shortChat(taskChat.id, taskBot.id, start + t * 1000, pick)
        );
      }
      return {
        id: projectId,
        name: `repo-${p}`,
        repoPath,
        baseBranch: "main",
        remote: null,
        chiefBotId: chief.id,
        // No standup or digest is due during the run.
        standupAt: Date.now(),
        digestedAt: Date.now(),
        createdAt: start,
      };
    });

  db.exec("BEGIN");
  db.prepare(
    "UPDATE docs SET data = json_set(data, '$.updatedAt', ?) WHERE collection = 'conversations'"
  ).run(now - 2 * 86_400_000);
  for (const bot of bots) {
    putDoc.run("bots", bot.id, JSON.stringify(bot));
  }
  for (const conversation of conversations) {
    putDoc.run("conversations", conversation.id, JSON.stringify(conversation));
  }
  for (const project of projects) {
    putDoc.run("projects", project.id, JSON.stringify(project));
  }
  for (const item of items) {
    putItem.run(
      item.id,
      item.conversationId,
      item.createdAt,
      JSON.stringify(item)
    );
  }
  db.exec("COMMIT");
  db.close();
  return {
    chats,
    longChats,
    // Atlas's chat (open while they stream) and then the other ordinary bots', in sidebar order.
    streamers: [
      ...longChats.slice(0, 1),
      ...chats.filter(({ name }) => !LONG_CHATS.some((long) => long === name)),
    ].map(({ id }) => id),
  };
}
