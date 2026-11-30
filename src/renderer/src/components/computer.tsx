import {
  ChevronRight,
  Circle,
  FileText,
  Folder,
  GraduationCap,
  Hand,
  Loader2,
  MousePointer2,
  X,
} from "lucide-react";
import type { KeyboardEvent, MouseEvent, WheelEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { confirmDialog } from "@/components/dialog";
import { MarkGlyph } from "@/components/mark";
import { SlotEntryView } from "@/components/mod-ui";
import { ModPanels } from "@/components/mods";
import { Button, cx, IconButton, inputClass, Segmented } from "@/components/ui";
import { api, on } from "@/lib/bridge";
import { bytes } from "@/lib/format";
import { useSlot } from "@/lib/mod-ui";
import { useMods } from "@/lib/mods";
import { actions, useBot, useStore } from "@/lib/store";
import type { ScreenInput } from "@/shared/api";
import { modBot } from "@/shared/mod-views";
import type { Changes, ScreenInfo, WorkspaceEntry } from "@/shared/types";

const SPECIAL_KEYS: Record<string, string> = {
  Enter: "Enter",
  Backspace: "Backspace",
  Tab: "Tab",
  Escape: "Escape",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};

const modifiersOf = (event: KeyboardEvent | MouseEvent) =>
  (
    [
      event.shiftKey && "shift",
      event.ctrlKey && "control",
      event.altKey && "alt",
      event.metaKey && "meta",
    ] as const
  ).filter((modifier): modifier is "shift" | "control" | "alt" | "meta" =>
    Boolean(modifier)
  );

function Screen({ botId }: { botId: string }) {
  const image = useRef<HTMLImageElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const screen = useStore((state) => state.screens[botId]) as
    | ScreenInfo
    | undefined;
  const [hasFrame, setHasFrame] = useState(false);
  const [address, setAddress] = useState("");
  const [teaching, setTeaching] = useState<{
    startedAt: number;
    stopping: boolean;
    goal: string;
    error: string;
  } | null>(null);
  const [now, setNow] = useState(Date.now());
  const items = useStore((state) => state.items);

  useEffect(() => {
    let url = "";
    setHasFrame(false);
    void api.watchScreen(botId).then(
      (info) =>
        info &&
        useStore.setState((state) => ({
          screens: { ...state.screens, [botId]: info },
        }))
    );
    const stop = on("frame", (frame) => {
      if (frame.botId !== botId || !image.current) {
        return;
      }
      const next = URL.createObjectURL(
        new Blob([frame.jpeg as Uint8Array<ArrayBuffer>], {
          type: "image/jpeg",
        })
      );
      image.current.src = next;
      if (url) {
        URL.revokeObjectURL(url);
      }
      url = next;
      setHasFrame(true);
    });
    return () => {
      stop();
      void api.watchScreen(null);
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [botId]);

  useEffect(() => setAddress(screen?.url ?? ""), [screen?.url]);

  useEffect(() => {
    if (!teaching) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [teaching]);

  const controlling = screen?.controlledBy === "user";

  const send = (input: ScreenInput) => {
    if (controlling) {
      void api.screenInput(botId, input);
    }
  };
  const point = (event: MouseEvent | WheelEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const natural = image.current;
    const width = natural?.naturalWidth || 1280;
    const height = natural?.naturalHeight || 800;
    return {
      x: ((event.clientX - rect.left) / rect.width) * width,
      y: ((event.clientY - rect.top) / rect.height) * height,
    };
  };
  const mouse =
    (type: "mouseDown" | "mouseUp" | "mouseMove") => (event: MouseEvent) => {
      if (type === "mouseDown") {
        surface.current?.focus();
      }
      send({
        type,
        ...point(event),
        button: event.button === 2 ? "right" : "left",
        clickCount: event.detail || 1,
      });
    };
  const key = (type: "keyDown" | "keyUp") => (event: KeyboardEvent) => {
    if (!controlling) {
      return;
    }
    event.preventDefault();
    const modifiers = modifiersOf(event);
    const special = SPECIAL_KEYS[event.key];
    const printable = event.key.length === 1;
    if (!(special || printable)) {
      return;
    }
    const keyCode = special ?? (event.key === " " ? "Space" : event.key);
    send({ type, keyCode, modifiers });
    if (
      type === "keyDown" &&
      !event.metaKey &&
      !event.ctrlKey &&
      (printable || event.key === "Enter")
    ) {
      send({ type: "char", keyCode: event.key === "Enter" ? "\r" : event.key });
    }
  };

  /** Handing back also settles any takeover the bot is waiting on. */
  const handBack = async () => {
    await api.setScreenControl(botId, "bot");
    const waiting = Object.values(items)
      .flat()
      .filter(
        (item) =>
          item.kind === "takeover" &&
          item.botId === botId &&
          item.status === "pending"
      );
    await Promise.all(waiting.map((item) => api.resolveTakeover(item.id)));
  };

  const elapsed = teaching ? Math.floor((now - teaching.startedAt) / 1000) : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col justify-center bg-black px-3 py-4">
        <div className="overflow-hidden rounded-xl bg-[#1b1b1d] shadow-2xl ring-1 ring-white/10">
          <div className="flex h-9 items-center gap-2 border-b border-white/10 px-3">
            <span className="flex gap-1.5">
              <span className="size-2.5 rounded-full bg-white/15" />
              <span className="size-2.5 rounded-full bg-white/15" />
              <span className="size-2.5 rounded-full bg-white/15" />
            </span>
            <form
              className="flex-1"
              onSubmit={(event) => {
                event.preventDefault();
                void api.navigateScreen(botId, address);
              }}
            >
              <input
                className="selectable h-6 w-full rounded-md bg-white/8 px-2.5 text-[11.5px] text-white/80 outline-none placeholder:text-white/30 disabled:cursor-default"
                disabled={!controlling}
                onChange={(event) => setAddress(event.target.value)}
                placeholder={screen?.title || "New Tab"}
                value={address}
              />
            </form>
          </div>
          {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: a remote screen; while you're in control, pointer and keys go to the bot's browser. */}
          <div
            className={cx(
              "relative aspect-[1280/800] w-full outline-none",
              controlling ? "cursor-default" : "cursor-not-allowed"
            )}
            data-testid="screen"
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={key("keyDown")}
            onKeyUp={key("keyUp")}
            onMouseDown={mouse("mouseDown")}
            onMouseMove={mouse("mouseMove")}
            onMouseUp={mouse("mouseUp")}
            onWheel={(event) =>
              send({
                type: "wheel",
                ...point(event),
                deltaX: -event.deltaX,
                deltaY: -event.deltaY,
              })
            }
            ref={surface}
            role="application"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the screen takes keyboard focus so typing reaches the bot's browser.
            tabIndex={0}
          >
            <img
              alt=""
              className={cx(
                "absolute inset-0 size-full bg-white object-contain",
                !hasFrame && "opacity-0"
              )}
              draggable={false}
              height={800}
              ref={image}
              width={1280}
            />
            {!hasFrame && (
              <div className="absolute inset-0 flex items-center justify-center text-white/40">
                <Loader2 className="animate-spin" size={20} />
              </div>
            )}
            {controlling && (
              <div className="ring-link pointer-events-none absolute inset-0 ring-2 ring-inset" />
            )}
          </div>
        </div>
        <div className="mt-3 flex items-center justify-center gap-2 text-[12px] text-white/60">
          {teaching ? (
            <span className="flex items-center gap-1.5 text-white">
              <Circle
                className="fill-danger text-danger animate-pulse"
                size={10}
              />
              Watching and learning · {Math.floor(elapsed / 60)}:
              {String(elapsed % 60).padStart(2, "0")}
            </span>
          ) : controlling ? (
            <span className="flex items-center gap-1.5 text-white">
              <Hand size={13} /> You're in control
            </span>
          ) : screen?.working ? (
            <span className="flex items-center gap-1.5">
              <span className="bg-success size-2 animate-pulse rounded-full" />{" "}
              Working
            </span>
          ) : (
            <span>Idle</span>
          )}
        </div>
      </div>

      <div className="border-line bg-bg shrink-0 border-t p-3">
        {teaching ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={async (event) => {
              event.preventDefault();
              setTeaching({ ...teaching, stopping: true, error: "" });
              const result = await api.finishTeaching(botId, teaching.goal);
              if ("error" in result) {
                setTeaching(null);
                await confirmDialog({
                  title: "Couldn't save the skill",
                  message: result.error,
                  cancellable: false,
                });
                return;
              }
              setTeaching(null);
              actions.openModal({ kind: "skill", skillId: result.id });
            }}
          >
            <input
              autoFocus
              className={inputClass}
              onChange={(event) =>
                setTeaching({ ...teaching, goal: event.target.value })
              }
              placeholder="What are you teaching? e.g. Export weekly signups"
              value={teaching.goal}
            />
            <div className="flex gap-2">
              <Button
                className="flex-1"
                disabled={teaching.stopping}
                type="submit"
                variant="primary"
              >
                {teaching.stopping ? (
                  <Loader2 className="animate-spin" size={14} />
                ) : null}
                {teaching.stopping
                  ? "Writing the skill…"
                  : "Stop and save skill"}
              </Button>
              <Button
                disabled={teaching.stopping}
                onClick={() => {
                  void api.cancelTeaching(botId);
                  setTeaching(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex gap-2">
            {controlling ? (
              <Button
                className="flex-1"
                onClick={() => void handBack()}
                variant="primary"
              >
                Hand back to bot
              </Button>
            ) : (
              <Button
                className="flex-1"
                onClick={() => void api.setScreenControl(botId, "user")}
                variant="primary"
              >
                <MousePointer2 size={14} /> Take control
              </Button>
            )}
            <Button
              onClick={() => {
                void api.startTeaching(botId);
                setTeaching({
                  startedAt: Date.now(),
                  stopping: false,
                  goal: "",
                  error: "",
                });
              }}
              title="Do a task once while the bot watches; it becomes a reusable skill."
            >
              <GraduationCap size={15} /> Teach a task
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function TerminalLog({ botId }: { botId: string }) {
  const entries = useStore((state) => state.terminal);
  const bots = useStore((state) => state.bots);
  const [scope, setScope] = useState<"bot" | "all">("bot");
  const end = useRef<HTMLDivElement>(null);
  const shown = entries.filter(
    (entry) => scope === "all" || entry.botId === botId
  );

  // A block, not an arrow's value: scrollIntoView returns a promise now, which
  // React would take for the cleanup and call when the log closes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the log as commands arrive.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [shown.length]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0d0d0e]">
      <div className="flex shrink-0 justify-end p-2">
        <Segmented
          onChange={setScope}
          options={[
            { value: "bot", label: "This bot" },
            { value: "all", label: "All bots" },
          ]}
          value={scope}
        />
      </div>
      <div className="selectable min-h-0 flex-1 overflow-y-auto px-4 pb-4 font-mono text-[12px] text-white/85">
        {shown.length === 0 && (
          <p className="py-10 text-center font-sans text-[13px] text-white/40">
            No commands yet.
          </p>
        )}
        {shown.map((entry) => {
          const bot = bots.find((candidate) => candidate.id === entry.botId);
          return (
            <div className="mb-4" key={entry.id}>
              <div className="flex items-center gap-2 text-white">
                {bot && <MarkGlyph mark={bot.mark} size={14} />}
                <span className="text-success">$</span>
                <span className="break-all">{entry.command}</span>
                <span className="ml-auto shrink-0 font-sans text-[11px] text-white/40">
                  {entry.exitCode === null ? (
                    <Loader2 className="animate-spin" size={12} />
                  ) : (
                    `exit ${entry.exitCode}`
                  )}
                </span>
              </div>
              {entry.output ? (
                <pre className="mt-1 max-h-72 overflow-auto break-all whitespace-pre-wrap text-white/60">
                  {entry.output.trimEnd()}
                </pre>
              ) : null}
            </div>
          );
        })}
        <div ref={end} />
      </div>
    </div>
  );
}

/** The bot's own folder: its task worktree, its project's repo, or the shared computer. */
function Files({ botId }: { botId: string }) {
  const [listing, setListing] = useState<{
    root: string;
    dir: string;
    entries: WorkspaceEntry[];
  } | null>(null);
  const [dir, setDir] = useState<string | null>(null);
  const terminal = useStore((state) => state.terminal);
  const items = useStore((state) => state.items);

  // Refresh when bots do things that might touch files.
  // biome-ignore lint/correctness/useExhaustiveDependencies: terminal and chat activity are refresh triggers.
  useEffect(() => {
    void api.listFiles(botId, dir).then(setListing);
  }, [botId, dir, terminal, items]);

  const root = listing?.root ?? "";
  const current = listing?.dir ?? root;
  const entries = listing?.entries ?? [];
  const parts =
    current.length > root.length
      ? current.slice(root.length + 1).split("/")
      : [];
  const at = (count: number) => [root, ...parts.slice(0, count)].join("/");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-line flex h-11 shrink-0 items-center gap-1 border-b px-3 text-[12.5px]">
        <button
          className="hover:bg-surface rounded px-1.5 py-0.5 font-medium"
          onClick={() => setDir(null)}
          title={root}
          type="button"
        >
          {root.split("/").pop() || "Workspace"}
        </button>
        {parts.map((part, i) => (
          <span className="flex items-center gap-1" key={at(i + 1)}>
            <ChevronRight className="text-fg-3" size={13} />
            <button
              className="hover:bg-surface rounded px-1.5 py-0.5"
              onClick={() => setDir(at(i + 1))}
              type="button"
            >
              {part}
            </button>
          </span>
        ))}
        <button
          className="text-link ml-auto hover:underline"
          onClick={() => void api.revealInFinder(current)}
          type="button"
        >
          Show in Finder
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {entries.length === 0 && (
          <p className="text-fg-3 py-10 text-center text-[13px]">
            Nothing here yet.
          </p>
        )}
        {entries.map((entry) => (
          <button
            className="hover:bg-surface flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px]"
            key={entry.path}
            onClick={() =>
              entry.dir
                ? setDir(entry.path)
                : actions.openModal({ kind: "file", path: entry.path })
            }
            type="button"
          >
            {entry.dir ? (
              <Folder className="text-link" size={16} />
            ) : (
              <FileText className="text-fg-3" size={16} />
            )}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            {!entry.dir && (
              <span className="text-fg-3 text-[11.5px]">
                {bytes(entry.size)}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

type DiffLine = { text: string; kind: "add" | "remove" | "hunk" | "context" };
type FileDiff = { path: string; lines: DiffLine[] };

const DIFF_HEADER = /^diff --git a\/(?<path>.+?) b\//u;
const META_LINE =
  /^(?:index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (?:from|to) )/u;

/** Splits a unified diff into files, dropping the header noise people don't read. */
function parsePatch(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  for (const line of patch.split("\n")) {
    const header = DIFF_HEADER.exec(line);
    if (header?.groups) {
      files.push({ path: header.groups.path ?? "", lines: [] });
      continue;
    }
    const current = files.at(-1);
    if (!current || META_LINE.test(line)) {
      continue;
    }
    const kind = line.startsWith("@@")
      ? "hunk"
      : line.startsWith("+")
        ? "add"
        : line.startsWith("-")
          ? "remove"
          : "context";
    current.lines.push({ text: line, kind });
  }
  return files;
}

/** A project bot's work for review: commits on its branch, then the diff file by file. */
function ChangesView({ botId }: { botId: string }) {
  const [changes, setChanges] = useState<Changes | null | undefined>(undefined);
  const terminal = useStore((state) => state.terminal);
  const items = useStore((state) => state.items);

  // biome-ignore lint/correctness/useExhaustiveDependencies: terminal and chat activity are refresh triggers.
  useEffect(() => {
    void api.changes(botId).then(setChanges);
  }, [botId, terminal, items]);

  const files = useMemo(
    () => parsePatch(changes?.patch ?? ""),
    [changes?.patch]
  );
  if (changes === undefined) {
    return (
      <Loader2 className="text-fg-3 mx-auto mt-10 animate-spin" size={18} />
    );
  }
  if (
    !changes ||
    (changes.files.length === 0 &&
      changes.untracked.length === 0 &&
      changes.commits.length === 0)
  ) {
    return (
      <p className="text-fg-3 py-10 text-center text-[13px]">No changes yet.</p>
    );
  }
  const added = changes.files.reduce((sum, file) => sum + file.added, 0);
  const removed = changes.files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <div
      className="selectable min-h-0 flex-1 overflow-y-auto px-4 pb-6"
      data-testid="changes"
    >
      <p className="text-fg-2 py-3 text-[12.5px]">
        {changes.commits.length}{" "}
        {changes.commits.length === 1 ? "commit" : "commits"} ·{" "}
        {changes.files.length} {changes.files.length === 1 ? "file" : "files"} ·{" "}
        <span className="text-success">+{added}</span>{" "}
        <span className="text-danger">-{removed}</span>
      </p>
      {changes.commits.length > 0 ? (
        <div className="bg-surface mb-4 overflow-hidden rounded-xl">
          {changes.commits.map((commit) => (
            <div
              className="not-last:border-line flex gap-2.5 px-3 py-2 text-[12.5px] not-last:border-b"
              key={commit.hash}
            >
              <code className="text-fg-3 font-mono">{commit.hash}</code>
              <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
            </div>
          ))}
        </div>
      ) : null}
      {changes.untracked.length > 0 ? (
        <p className="text-fg-2 mb-3 text-[12.5px]">
          New files not yet committed:{" "}
          <span className="font-mono">{changes.untracked.join(", ")}</span>
        </p>
      ) : null}
      {files.map((file) => {
        const stats = changes.files.find((entry) => entry.path === file.path);
        return (
          <section
            className="ring-line mb-3 overflow-hidden rounded-xl ring-1"
            key={file.path}
          >
            <header className="bg-surface flex items-center gap-2 px-3 py-2 text-[12.5px]">
              <span className="min-w-0 flex-1 truncate font-mono">
                {file.path}
              </span>
              {stats ? (
                <span className="font-mono text-[11.5px]">
                  <span className="text-success">+{stats.added}</span>{" "}
                  <span className="text-danger">-{stats.removed}</span>
                </span>
              ) : null}
            </header>
            <pre className="overflow-x-auto py-1 font-mono text-[11.5px] leading-[1.55]">
              {file.lines.map((line, i) => (
                <div
                  className={cx(
                    "px-3 whitespace-pre",
                    line.kind === "add" && "bg-success/12 text-success",
                    line.kind === "remove" && "bg-danger/10 text-danger",
                    line.kind === "hunk" && "text-link bg-link/5"
                  )}
                  // biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no identity besides their position.
                  key={i}
                >
                  {line.text || " "}
                </div>
              ))}
            </pre>
          </section>
        );
      })}
      {changes.truncated ? (
        <p className="text-fg-3 text-center text-[12px]">
          The diff is too long to show in full.
        </p>
      ) : null}
    </div>
  );
}

/** A built-in tab, or "mod:<key>" for a tab in the inspector.tabs slot. */
type Tab =
  | "screen"
  | "terminal"
  | "files"
  | "changes"
  | "mods"
  | `mod:${string}`;

export function ComputerPanel({ botId }: { botId: string }) {
  const bot = useBot(botId);
  const projects = useStore((state) => state.projects);
  const [picked, setPicked] = useState<Tab>("screen");
  const hasModPanels = useMods((state) => state.panels.length > 0);
  const modTabs = useSlot("inspector.tabs");
  if (!bot) {
    return null;
  }
  const tabs: { value: Tab; label: string }[] = [
    { value: "screen", label: "Screen" },
    { value: "terminal", label: "Terminal" },
    { value: "files", label: "Files" },
    ...(bot.projectId ? [{ value: "changes" as const, label: "Changes" }] : []),
    ...(hasModPanels ? [{ value: "mods" as const, label: "Mods" }] : []),
    ...modTabs.map((entry) => ({
      value: `mod:${entry.key}` as const,
      label: entry.title ?? "Mod",
    })),
  ];
  const modTab = modTabs.find((entry) => `mod:${entry.key}` === picked);
  // A tab that went away (its mod was turned off) falls back to the screen.
  const tab = tabs.some(({ value }) => value === picked) ? picked : "screen";
  return (
    <aside
      className="border-line bg-bg flex h-full w-[560px] shrink-0 flex-col border-l"
      data-testid="computer"
    >
      <header className="drag flex h-[54px] shrink-0 items-center gap-2 px-3">
        <MarkGlyph mark={bot.mark} size={22} />
        <span
          className="min-w-0 truncate text-[14px] font-semibold"
          title={`${bot.name}'s computer`}
        >
          {bot.name}
        </span>
        <div className="flex-1" />
        <Segmented onChange={setPicked} options={tabs} value={tab} />
        <IconButton
          label="Close"
          onClick={() => actions.togglePanel("computer")}
        >
          <X size={16} />
        </IconButton>
      </header>
      {tab === "screen" && <Screen botId={botId} />}
      {tab === "terminal" && <TerminalLog botId={botId} />}
      {tab === "files" && <Files botId={botId} />}
      {tab === "changes" && <ChangesView botId={botId} />}
      {tab === "mods" && <ModPanels botId={botId} />}
      {modTab && tab === picked ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          <SlotEntryView
            entry={modTab}
            key={modTab.key}
            props={{ bot: modBot(bot, projects) }}
            where="slot inspector.tabs"
          />
        </div>
      ) : null}
    </aside>
  );
}
