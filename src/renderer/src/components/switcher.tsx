import {
  Bot as BotIcon,
  Cable,
  CornerDownLeft,
  Database,
  FolderGit2,
  Import,
  Info,
  Keyboard,
  Monitor,
  Pause,
  Play,
  Plus,
  Puzzle,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  User,
} from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { importBotFromFile } from "@/components/import-bot";
import { BotAvatar, GroupAvatar, MarkGlyph } from "@/components/mark";
import { addProject, hireTemplate } from "@/components/new-chat";
import { conversationTitle } from "@/components/sidebar";
import { cx, useEscape } from "@/components/ui";
import { WaitingLine } from "@/components/waiting";
import { api } from "@/lib/bridge";
import type { SettingsTab } from "@/lib/store";
import { actions, findBot, useStore } from "@/lib/store";
import type { Findable } from "@/lib/switcher";
import { rank } from "@/lib/switcher";
import { stageLabel } from "@/shared/policy";
import { BOT_TEMPLATES } from "@/shared/templates";
import type { Waiting } from "@/shared/types";

// ⌘K: one field that reaches any chat, bot, project or setting, and the
// common actions, by keyboard. It's navigation, not a dashboard: picking a
// row goes there and closes.

type Entry = Findable & {
  id: string;
  kind: "chat" | "project" | "action" | "setting";
  subtitle?: string;
  waiting?: Waiting;
  icon: ReactNode;
  /** A shortcut, or what kind of thing it is, on the right. */
  hint?: string;
  run: () => void;
};

/** Chats listed under Recent before anything is typed. */
const RECENT = 6;
/** Rows drawn for a query; past this, typing more narrows it down. */
const MAX_RESULTS = 50;

const SETTINGS: {
  tab: SettingsTab;
  title: string;
  /** What's there, as its row says it. */
  about: string;
  keywords: string;
  icon: ReactNode;
}[] = [
  {
    tab: "general",
    title: "General",
    about: "Your name and photo, appearance, text size, open at login",
    keywords:
      "name photo appearance dark light theme text size workspace open at login keep awake menu bar",
    icon: <User size={16} />,
  },
  {
    tab: "models",
    title: "Models",
    about: "Plans, AI gateway, models, usage and limits",
    keywords:
      "plan Claude ChatGPT Codex Copilot AI gateway model effort usage limits sign in when a plan runs out light model",
    icon: <BotIcon size={16} />,
  },
  {
    tab: "permissions",
    title: "Permissions",
    about: "Commands bots run, and what's always allowed",
    keywords: "approvals commands always allow rules",
    icon: <ShieldCheck size={16} />,
  },
  {
    tab: "connectors",
    title: "Connectors",
    about: "MCP servers that give bots more tools",
    keywords: "MCP servers tools",
    icon: <Cable size={16} />,
  },
  {
    tab: "skills",
    title: "Skills",
    about: "Recipes bots follow when you cite them",
    keywords: "teach recipes",
    icon: <Sparkles size={16} />,
  },
  {
    tab: "mods",
    title: "Mods",
    about: "Change how the app looks and works",
    keywords: "theme css plugins",
    icon: <Puzzle size={16} />,
  },
  {
    tab: "data",
    title: "Data",
    about: "Data folder, logs, delete everything",
    keywords: "folder logs export delete everything",
    icon: <Database size={16} />,
  },
  {
    tab: "developer",
    title: "Developer",
    about: "The ngb command, and bots over MCP",
    keywords: "ngb command terminal MCP scripts CI",
    icon: <SquareTerminal size={16} />,
  },
];

const icon = (node: ReactNode) => (
  <span className="bg-surface text-fg-2 flex size-7 items-center justify-center rounded-full">
    {node}
  </span>
);

/** Every row the switcher can show, most pressing first: chats waiting on you, then by how recent. */
function useEntries(): Entry[] {
  const conversations = useStore((state) => state.conversations);
  const bots = useStore((state) => state.bots);
  const projects = useStore((state) => state.projects);
  const waiting = useStore((state) => state.waiting);
  const paused = useStore((state) => state.paused);
  const selectedId = useStore((state) => state.selectedId);

  return useMemo(() => {
    const projectName = (projectId: string | undefined) =>
      projects.find(({ id }) => id === projectId)?.name;

    const chats = [...conversations]
      .sort(
        (a, b) =>
          Number(Boolean(waiting[b.id])) - Number(Boolean(waiting[a.id])) ||
          b.updatedAt - a.updatedAt
      )
      .map((conversation): Entry => {
        const members = conversation.botIds.flatMap(
          (id) => findBot(bots, id) ?? []
        );
        const [first] = members;
        const project = projects.find(({ id }) => id === first?.projectId);
        const where = projectName(first?.projectId);
        const subtitle =
          conversation.kind === "group"
            ? `Group · ${members.map(({ name }) => name).join(", ")}`
            : first?.task
              ? `Task bot · ${stageLabel(first.task, project)}${where ? ` · ${where}` : ""}`
              : [first?.role, where].filter(Boolean).join(" · ");
        return {
          id: conversation.id,
          kind: "chat",
          title: conversationTitle(conversation, bots),
          keywords: `${subtitle} ${first?.task ? "task" : ""}`,
          subtitle,
          waiting: waiting[conversation.id],
          icon:
            conversation.kind === "group" ? (
              <GroupAvatar members={members} size={28} />
            ) : first ? (
              <BotAvatar mark={first.mark} size={28} />
            ) : (
              icon(<BotIcon size={16} />)
            ),
          hint: "Chat",
          run: () => void actions.select(conversation.id),
        };
      });

    const projectEntries = projects.map(
      (project): Entry => ({
        id: `project:${project.id}`,
        kind: "project",
        title: project.name,
        keywords: `project repo ${project.repoPath}`,
        subtitle: `Project · ${project.repoPath}`,
        icon: icon(<FolderGit2 size={16} />),
        hint: "Project",
        run: () => void actions.select(`dm:${project.chiefBotId}`),
      })
    );

    const open = conversations.find(({ id }) => id === selectedId);
    const openBot = findBot(bots, open?.botIds[0]);
    const taken = new Set(bots.map(({ name }) => name));
    const actionEntries: Entry[] = [
      {
        id: "new-chat",
        kind: "action",
        title: "New chat",
        keywords: "hire add bot group",
        icon: icon(<Plus size={16} />),
        hint: "⌘N",
        run: () => actions.openModal({ kind: "new-chat" }),
      },
      {
        id: "create-bot",
        kind: "action",
        title: "Create a bot",
        keywords: "new make",
        icon: icon(<Plus size={16} />),
        run: () => actions.openModal({ kind: "create-bot" }),
      },
      {
        id: "add-project",
        kind: "action",
        title: "Add a project",
        keywords: "repo git chief",
        icon: icon(<FolderGit2 size={16} />),
        hint: "⇧⌘O",
        run: () => void addProject(),
      },
      {
        id: "import-bot",
        kind: "action",
        title: "Import a bot",
        keywords: "pack ngbbot file",
        icon: icon(<Import size={16} />),
        run: () => void importBotFromFile(),
      },
      ...(open
        ? [
            {
              id: "details",
              kind: "action" as const,
              title: "Show details",
              keywords: `info instructions routines memory ${open.kind === "group" ? "" : (openBot?.name ?? "")}`,
              icon: icon(<Info size={16} />),
              hint: "⌘I",
              run: () => actions.toggleDetails(),
            },
          ]
        : []),
      ...(openBot
        ? [
            {
              id: "computer",
              kind: "action" as const,
              title: "Show computer",
              keywords: `screen browser terminal files changes ${openBot.name}`,
              icon: icon(<Monitor size={16} />),
              hint: "⇧⌘C",
              run: () => actions.toggleComputer(),
            },
          ]
        : []),
      {
        id: "pause",
        kind: "action",
        title: paused ? "Resume all bots" : "Pause all bots",
        keywords: "stop team",
        icon: icon(paused ? <Play size={16} /> : <Pause size={16} />),
        run: () => void api.setPaused(!paused),
      },
      {
        id: "shortcuts",
        kind: "action",
        title: "Keyboard shortcuts",
        keywords: "keys help",
        icon: icon(<Keyboard size={16} />),
        hint: "⌘/",
        run: () => actions.openModal({ kind: "shortcuts" }),
      },
      {
        id: "settings",
        kind: "action",
        title: "Settings",
        keywords: "preferences",
        icon: icon(<Settings size={16} />),
        hint: "⌘,",
        run: () => actions.openModal({ kind: "settings" }),
      },
      ...BOT_TEMPLATES.filter(({ name }) => !taken.has(name)).map(
        (template): Entry => ({
          id: `hire:${template.name}`,
          kind: "action",
          title: `Hire ${template.name}`,
          keywords: `new bot ${template.role} ${template.blurb}`,
          subtitle: template.blurb,
          icon: <MarkGlyph mark={template.mark} size={28} />,
          run: () => void hireTemplate(template),
        })
      ),
    ];

    const settingEntries = SETTINGS.map(
      (setting): Entry => ({
        id: `settings:${setting.tab}`,
        kind: "setting",
        title: setting.title,
        keywords: `settings ${setting.keywords}`,
        subtitle: setting.about,
        icon: icon(setting.icon),
        hint: "Settings",
        run: () => actions.openModal({ kind: "settings", tab: setting.tab }),
      })
    );

    return [...chats, ...projectEntries, ...actionEntries, ...settingEntries];
  }, [conversations, bots, projects, waiting, paused, selectedId]);
}

type Section = { title: string; entries: Entry[] };

/**
 * What shows for a query: with none, what needs you, recent chats (not the
 * open one, so ⌘K Return goes back to the last) and actions; otherwise the best
 * matches.
 */
function sectionsFor(
  entries: Entry[],
  query: string,
  openId: string | null
): Section[] {
  if (query.trim()) {
    const found = rank(entries, query).slice(0, MAX_RESULTS);
    const search: Entry = {
      id: "search-messages",
      kind: "action",
      title: `Search messages for “${query.trim()}”`,
      icon: icon(<Search size={16} />),
      hint: "⌘F",
      run: () => actions.setSearching(true, query.trim()),
    };
    return [{ title: "", entries: [...found, search] }];
  }
  const chats = entries.filter(({ kind }) => kind === "chat");
  const basics = entries.filter(
    ({ kind, id }) => kind === "action" && !id.startsWith("hire:")
  );
  return [
    { title: "Needs you", entries: chats.filter(({ waiting }) => waiting) },
    {
      title: "Recent",
      entries: chats
        .filter(({ waiting, id }) => !waiting && id !== openId)
        .slice(0, RECENT),
    },
    { title: "Actions", entries: basics },
  ].filter(({ entries: listed }) => listed.length > 0);
}

/** After a jump, typing goes straight to the chat. */
const focusComposer = () =>
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>('[data-testid="composer"]')?.focus()
  );

export function Switcher() {
  const entries = useEntries();
  const openId = useStore((state) => state.selectedId);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const close = () => actions.openModal(null);
  useEscape(close);

  const sections = useMemo(
    () => sectionsFor(entries, query, openId),
    [entries, query, openId]
  );
  const rows = sections.flatMap(({ entries: listed }) => listed);
  const at = Math.min(highlight, rows.length - 1);

  // The highlighted row stays in view as the arrows move it.
  useEffect(() => {
    list.current
      ?.querySelector(`[data-row="${at}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const pick = (entry: Entry | undefined) => {
    if (!entry) {
      return;
    }
    close();
    entry.run();
    if (entry.kind === "chat" || entry.kind === "project") {
      focusComposer();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const down =
      event.key === "ArrowDown" || (event.ctrlKey && event.key === "n");
    const up = event.key === "ArrowUp" || (event.ctrlKey && event.key === "p");
    if (down || up) {
      event.preventDefault();
      const step = down ? 1 : -1;
      setHighlight((at + step + rows.length) % rows.length);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      pick(rows[at]);
    }
  };

  let index = 0;
  return (
    <div className="animate-fade fixed inset-0 z-50 flex justify-center bg-[var(--overlay)] px-6 pt-[12vh]">
      <button
        aria-label="Close"
        className="absolute inset-0 cursor-default"
        onClick={close}
        type="button"
      />
      <div
        aria-label="Go to"
        aria-modal
        className="animate-rise bg-raised shadow-float ring-line relative flex max-h-[min(560px,76vh)] w-[600px] flex-col self-start overflow-hidden rounded-[18px] ring-1"
        role="dialog"
      >
        <div className="border-line flex h-14 shrink-0 items-center gap-3 border-b px-4">
          <Search className="text-fg-3 shrink-0" size={18} />
          <input
            aria-activedescendant={rows[at] ? `switcher-${at}` : undefined}
            aria-controls="switcher-list"
            aria-expanded
            autoFocus
            className="selectable placeholder:text-fg-3 h-full flex-1 bg-transparent text-[15px] outline-none"
            data-testid="switcher"
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlight(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Go to a chat, bot, project or setting…"
            role="combobox"
            value={query}
          />
          <kbd className="text-fg-3 shrink-0 text-[11.5px]">esc</kbd>
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto p-1.5"
          id="switcher-list"
          ref={list}
          role="listbox"
        >
          {sections.map((section) => (
            <div key={section.title || "results"}>
              {section.title ? (
                <div className="text-fg-3 px-3 pt-2.5 pb-1 text-[11.5px] font-medium">
                  {section.title}
                </div>
              ) : null}
              {section.entries.map((entry) => {
                const row = index++;
                return (
                  <button
                    aria-selected={row === at}
                    className={cx(
                      "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left",
                      row === at && "bg-surface"
                    )}
                    data-row={row}
                    id={`switcher-${row}`}
                    key={`${section.title}-${entry.id}`}
                    onClick={() => pick(entry)}
                    onMouseMove={() => row !== at && setHighlight(row)}
                    role="option"
                    type="button"
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center">
                      {entry.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium">
                        {entry.title}
                      </span>
                      {entry.waiting ? (
                        <WaitingLine
                          className="text-[12px]"
                          waiting={entry.waiting}
                        />
                      ) : entry.subtitle ? (
                        <span className="text-fg-2 block truncate text-[12px]">
                          {entry.subtitle}
                        </span>
                      ) : null}
                    </span>
                    {entry.hint ? (
                      <span className="text-fg-3 shrink-0 pl-2 text-[11.5px]">
                        {entry.hint}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="border-line text-fg-3 flex h-9 shrink-0 items-center gap-4 border-t px-4 text-[11.5px]">
          <span>↑↓ to move</span>
          <span className="flex items-center gap-1">
            <CornerDownLeft size={12} /> to open
          </span>
          <span className="ml-auto">⌘/ for every shortcut</span>
        </div>
      </div>
    </div>
  );
}
