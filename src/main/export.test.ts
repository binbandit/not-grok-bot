import { expect, test } from "bun:test";
import type { ChatExport } from "@/export";
import { chatMarkdown, chatTitle, exportFileName } from "@/export";
import type { Conversation, Item } from "@/shared/types";

const clock = { locale: "en-US", timeZone: "UTC" };
const names = new Map([
  ["ada", "Ada"],
  ["rex", "Rex"],
]);
const at = (iso: string) => Date.parse(iso);
const base = { conversationId: "dm:ada" };

const direct: Conversation = {
  id: "dm:ada",
  kind: "direct",
  name: null,
  botIds: ["ada"],
  pinned: false,
  unread: false,
  preview: "",
  updatedAt: 0,
};

const items: Item[] = [
  {
    ...base,
    id: "1",
    kind: "user",
    createdAt: at("2026-11-20T09:14:00Z"),
    text: "Plan my meals",
    attachments: [
      { path: "/Users/sam/Computer/pantry.csv", name: "pantry.csv", size: 9 },
    ],
  },
  {
    ...base,
    id: "2",
    kind: "event",
    createdAt: at("2026-11-20T09:15:00Z"),
    botId: "ada",
    icon: "terminal",
    text: "Ran cat pantry_list.csv",
  },
  {
    ...base,
    id: "3",
    kind: "approval",
    createdAt: at("2026-11-20T09:16:00Z"),
    botId: "ada",
    tool: "run_command",
    title: "run a command",
    detail: "rm `old`.txt\nsecond line",
    status: "allowed",
  },
  {
    ...base,
    id: "4",
    kind: "choice",
    createdAt: at("2026-11-20T09:17:00Z"),
    botId: "ada",
    question: "Which plan?",
    options: ["Vegetarian", "Keto"],
    answer: 1,
  },
  {
    ...base,
    id: "5",
    kind: "file",
    createdAt: at("2026-11-26T18:02:00Z"),
    botId: "ada",
    file: { path: "/Users/sam/Computer/plan.md", name: "plan.md", size: 40 },
  },
  {
    ...base,
    id: "6",
    kind: "bot",
    createdAt: at("2026-11-26T18:03:00Z"),
    botId: "ada",
    text: "Here's the **plan**.\n\n- Mon: soup",
  },
  {
    ...base,
    id: "7",
    kind: "user",
    createdAt: at("2026-11-26T18:04:00Z"),
    text: "Thanks!",
    attachments: [],
    replyTo: "6",
  },
  {
    ...base,
    id: "8",
    kind: "error",
    createdAt: at("2026-11-26T18:05:00Z"),
    botId: "ada",
    text: "Gateway said\nno",
  },
];

test("a chat becomes Markdown with days, authors, times and activity lines", () => {
  const chat: ChatExport = {
    conversation: direct,
    items,
    names,
    userName: "Sam",
  };
  expect(chatMarkdown(chat, clock)).toBe(`# Chat with Ada

Nov 20 – 26, 2026

## Friday, November 20, 2026

**Sam** · 9:14 AM

Plan my meals

File: \`/Users/sam/Computer/pantry.csv\`

*Ran cat pantry\\_list.csv*

*Ada asked to run a command: \`\`rm \`old\`.txt\`\` (allowed)*

**Ada** · 9:17 AM

Which plan?

- [ ] A: Vegetarian
- [x] B: Keto

## Thursday, November 26, 2026

**Ada** · 6:02 PM

File: \`/Users/sam/Computer/plan.md\`

**Ada** · 6:03 PM

Here's the **plan**.

- Mon: soup

**Sam** · 6:04 PM

> Ada: Here's the plan. Mon: soup

Thanks!

*Error: Gateway said no*
`);
});

// Built from parts, so the fixture never looks like a real credential to a scanner.
const TOKEN = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
const withToken = `curl -H "Authorization: Bearer ${TOKEN}" https://api.github.com/user`;

test("an approval's command is exported with its credentials masked", () => {
  const markdown = chatMarkdown(
    {
      conversation: direct,
      items: [
        {
          ...base,
          id: "a",
          kind: "approval",
          createdAt: at("2026-11-20T09:16:00Z"),
          botId: "ada",
          tool: "run_command",
          title: "run a command",
          detail: withToken,
          status: "pending",
        },
      ],
      names,
      userName: "Sam",
    },
    clock
  );
  expect(markdown).toContain("api.github.com");
  expect(markdown).not.toContain(TOKEN);
});

test("groups are titled by name or members, and empty chats say so", () => {
  const group: Conversation = {
    ...direct,
    id: "group:1",
    kind: "group",
    botIds: ["ada", "rex", "gone"],
  };
  const chat: ChatExport = {
    conversation: group,
    items: [],
    names,
    userName: "",
  };
  expect(chatTitle(chat, clock)).toBe("Ada, Rex, and A bot");
  expect(
    chatTitle({ ...chat, conversation: { ...group, name: "Crew" } }, clock)
  ).toBe("Crew");
  expect(chatMarkdown(chat, clock)).toBe(
    "# Ada, Rex, and A bot\n\nGroup chat with Ada, Rex, and A bot · No messages yet\n"
  );
  expect(
    chatMarkdown(
      { conversation: direct, items: [], names, userName: "" },
      clock
    )
  ).toBe("# Chat with Ada\n\nNo messages yet\n");
});

test("file names swap out path separators and reserved characters", () => {
  expect(exportFileName("Chat with Ada")).toBe("Chat with Ada.md");
  expect(exportFileName("Q3: plans/ideas")).toBe("Q3- plans-ideas.md");
  expect(exportFileName("  ")).toBe("Chat.md");
});

test("reactions go under their message, the human's as theirs", () => {
  const markdown = chatMarkdown(
    {
      conversation: direct,
      items: [
        {
          ...base,
          id: "r",
          kind: "bot",
          createdAt: at("2026-11-20T09:20:00Z"),
          botId: "ada",
          text: "Booked it.",
          reactions: [
            { emoji: "❤️", at: 1 },
            { emoji: "👍", botId: "rex", at: 2 },
          ],
        },
      ],
      names,
      userName: "Sam",
    },
    clock
  );
  expect(markdown).toContain(
    "**Ada** · 9:20 AM\n\nBooked it.\n\n*Reactions: ❤️ Sam, 👍 Rex*"
  );
});
