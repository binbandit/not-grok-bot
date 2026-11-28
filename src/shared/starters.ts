import { TEAMMATE_TEMPLATES } from "@/shared/teammate-templates";
import type { Bot, Project } from "@/shared/types";

// A first thing to say to a bot you just hired, offered under its hello until
// you've said anything yourself, so nobody faces "What should I start on?"
// with nothing in mind. Picking one fills the composer; nothing is sent.

/** By ready-made bot's name (see templates.ts). */
const BY_TEMPLATE: Record<string, readonly string[]> = {
  "Chief of Staff": [
    "Plan my week with me",
    "Send me a digest every morning at 8",
    "What can you do for me?",
  ],
  "Inbox Triage": [
    "Sort my inbox and tell me what's urgent",
    "Draft a polite no to a meeting invite",
    "Check my inbox every morning at 9",
  ],
  Researcher: [
    "Compare the top three note-taking apps",
    "What's new in AI this week, with sources?",
    "What can you dig into for me?",
  ],
  "Meal Planner": [
    "Plan five dinners for this week",
    "Make a grocery list for tacos for six",
    "Remember that I'm vegetarian",
  ],
  Builder: [
    "Write a script that renames screenshots by date",
    "What's taking up space in my Downloads?",
    "What can you build for me?",
  ],
  Writer: [
    "Draft a launch post for my app",
    "Write an email asking for a deadline extension",
    "Make this clearer: ",
  ],
  "Deal Scout": [
    "Find the best price on AirPods Pro",
    "Watch a price for me and tell me when it drops",
    "What can you track for me?",
  ],
  Modder: [
    "Make the app warmer in light mode",
    "Add a menu command that tidies my chats",
    "What can I change?",
  ],
};

/** A repo's chief: work in, by the task or by the batch. */
const CHIEF = [
  "What would you work on first in this repo?",
  "Fix the failing tests",
  "Work through the open issues labeled bug",
];

/** By teammate template id (see teammate-templates.ts). */
const BY_TEAMMATE: Record<string, readonly string[]> = {
  "ci-watcher": ["Is main green?", "What failed in CI this week?"],
  "pr-reviewer": [
    "Review the open pull requests",
    "Which pull requests are waiting longest?",
  ],
  "issue-triager": [
    "Triage the open issues",
    "Which issues are ready to work on?",
  ],
  "dependency-gardener": [
    "What's out of date?",
    "Which updates are safe to take now?",
  ],
};

/** Any other bot. */
const ANY = ["What can you do?"];

/** What to offer as a first message to `bot`; none for task bots, which start on their task. */
export function startersFor(
  bot: Pick<Bot, "id" | "name" | "task">,
  project: Pick<Project, "chiefBotId" | "name"> | undefined
): readonly string[] {
  if (bot.task) {
    return [];
  }
  if (project) {
    if (project.chiefBotId === bot.id) {
      return CHIEF;
    }
    const teammate = TEAMMATE_TEMPLATES.find(
      ({ name }) => bot.name === `${project.name} ${name}`
    );
    return (teammate && BY_TEAMMATE[teammate.id]) ?? ANY;
  }
  return BY_TEMPLATE[bot.name] ?? ANY;
}
