import { expect, test } from "bun:test";
import type { Bot, Conversation, Project } from "@/shared/types";
import { chatBeside, chatOrder, sidebarChats } from "./chat-order";

const chat = (
  id: string,
  updatedAt: number,
  pinnedAt?: number
): Conversation => ({
  id,
  kind: "direct",
  name: null,
  botIds: [id.replace("dm:", "")],
  pinned: pinnedAt !== undefined,
  pinnedAt,
  unread: false,
  preview: "",
  updatedAt,
});

const bot = (id: string, home?: { id: string; task: boolean }): Bot => ({
  id,
  name: id,
  role: "",
  instructions: "",
  mark: { color: "blue", shape: "circle" },
  connectorIds: [],
  createdAt: 0,
  projectId: home?.id,
  task: home?.task
    ? {
        description: "",
        branch: `ngb/${id}`,
        worktreePath: "",
        startCommit: "",
        chiefId: "chief",
        status: "working",
        prUrl: null,
      }
    : undefined,
});

const project: Project = {
  id: "repo",
  name: "repo",
  repoPath: "/repo",
  baseBranch: "main",
  chiefBotId: "chief",
  createdAt: 0,
};

const lists = sidebarChats({
  conversations: [
    chat("dm:old", 1),
    chat("dm:task", 9),
    chat("dm:new", 5),
    chat("dm:chief", 2),
    chat("dm:pinned", 0, 1),
    chat("dm:watcher", 7),
  ],
  bots: [
    bot("old"),
    bot("new"),
    bot("pinned"),
    bot("chief", { id: "repo", task: false }),
    bot("task", { id: "repo", task: true }),
    bot("watcher", { id: "repo", task: false }),
  ],
  projects: [project],
});
const ids = (chats: Conversation[]) => chats.map(({ id }) => id);

test("chats are counted top to bottom: pinned, then projects, then newest", () => {
  expect(ids(chatOrder(lists, []))).toEqual([
    "dm:pinned",
    "dm:chief",
    "dm:task",
    "dm:watcher",
    "dm:new",
    "dm:old",
  ]);
  // A folded project is out of sight, so ⌘1 lands on the first chat you can see.
  expect(ids(chatOrder(lists, ["repo"]))).toEqual([
    "dm:pinned",
    "dm:new",
    "dm:old",
  ]);
});

test("pins keep the order they were pinned in, whatever's newest", () => {
  const pinned = sidebarChats({
    conversations: [
      chat("dm:second", 9, 20),
      chat("dm:first", 1, 10),
      chat("dm:third", 5, 30),
    ],
    bots: [bot("first"), bot("second"), bot("third")],
    projects: [],
  });
  expect(ids(pinned.pinned)).toEqual(["dm:first", "dm:second", "dm:third"]);
  expect(pinned.chats).toEqual([]);
});

test("a pinned chief sits with the pins, and its task bots stay in its repo", () => {
  const pinnedChief = sidebarChats({
    conversations: [chat("dm:chief", 2, 1), chat("dm:task", 9)],
    bots: [
      bot("chief", { id: "repo", task: false }),
      bot("task", { id: "repo", task: true }),
    ],
    projects: [project],
  });
  expect(ids(pinnedChief.pinned)).toEqual(["dm:chief"]);
  expect(pinnedChief.projects[0]?.chief).toBeNull();
  expect(ids(pinnedChief.projects[0]?.tasks ?? [])).toEqual(["dm:task"]);
});

test("a repo's teammates sit in its section, after its task bots", () => {
  const [repo] = lists.projects;
  expect(ids(repo?.teammates ?? [])).toEqual(["dm:watcher"]);
  expect(ids(lists.chats)).not.toContain("dm:watcher");
});

test("stepping through chats stops at either end", () => {
  const order = chatOrder(lists, []);
  expect(chatBeside(order, "dm:watcher", 1)).toBe("dm:new");
  expect(chatBeside(order, "dm:chief", -1)).toBe("dm:pinned");
  expect(chatBeside(order, "dm:pinned", -1)).toBeNull();
  expect(chatBeside(order, "dm:old", 1)).toBeNull();
  // With nothing open, down starts at the top and up at the bottom.
  expect(chatBeside(order, null, 1)).toBe("dm:pinned");
  expect(chatBeside(order, null, -1)).toBe("dm:old");
});
