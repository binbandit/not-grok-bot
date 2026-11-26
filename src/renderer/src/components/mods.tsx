import { FolderOpen, Puzzle, RotateCw, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cx, Group, IconButton, Row, Toggle } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useMods } from "@/lib/mods";
import type { ModInfo, ModPanelInfo } from "@/shared/api";

// Settings → Mods, and the Mods tab of a bot's computer where mods' panels show.

const COMMAND_LINK = "mod:";

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/** What a mod does, as a phrase: "Adds 1 tool and changes 2 places in the window". */
function summary(mod: ModInfo) {
  const parts = [
    mod.tools > 0 && plural(mod.tools, "tool"),
    mod.commands > 0 && plural(mod.commands, "command"),
    mod.panels > 0 && plural(mod.panels, "panel"),
  ].filter((part): part is string => Boolean(part));
  const adds =
    parts.length > 1
      ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
      : parts[0];
  const window =
    mod.windowPlaces > 0
      ? `changes ${plural(mod.windowPlaces, "place")} in the window`
      : null;
  if (adds && window) {
    return `Adds ${adds} and ${window}`;
  }
  if (adds) {
    return `Adds ${adds}`;
  }
  return window ? `C${window.slice(1)}` : "Running";
}

function ModStatusLine({ mod, safeMode }: { mod: ModInfo; safeMode: boolean }) {
  if (safeMode) {
    return <>Not loaded in safe mode</>;
  }
  if (!mod.enabled) {
    return <>Off</>;
  }
  if (mod.error) {
    return (
      <span className="selectable text-danger break-words">
        {mod.loadedAt === null
          ? "Couldn't load: "
          : "Couldn't load the latest version, so the previous one keeps running: "}
        {mod.error}
      </span>
    );
  }
  if (mod.uiError) {
    return (
      <span className="selectable text-danger break-words">
        Couldn't load ui.js: {mod.uiError}
      </span>
    );
  }
  if (mod.runtimeError) {
    return (
      <span className="selectable text-danger break-words">
        Error in {mod.runtimeError}
      </span>
    );
  }
  return <>{summary(mod)}</>;
}

function ModRow({ mod, safeMode }: { mod: ModInfo; safeMode: boolean }) {
  return (
    <Row>
      <Puzzle className="text-fg-2 shrink-0" size={16} />
      <span className="min-w-0 flex-1" data-testid={`mod-${mod.folder}`}>
        <span className="block">{mod.name}</span>
        {mod.description ? (
          <span className="text-fg-2 block text-[12px]">{mod.description}</span>
        ) : null}
        <span className="text-fg-3 block text-[12px]">
          <ModStatusLine mod={mod} safeMode={safeMode} />
        </span>
      </span>
      <Toggle
        checked={mod.enabled}
        label={mod.name}
        onChange={(enabled) => void api.setModEnabled(mod.folder, enabled)}
      />
    </Row>
  );
}

export function ModsSettings() {
  const { home, safeMode, mods } = useMods();
  const [reloading, setReloading] = useState(false);
  return (
    <>
      {safeMode ? (
        <div
          className="bg-surface mb-5 flex gap-3 rounded-2xl px-3.5 py-3 text-[13px]"
          data-testid="safe-mode"
        >
          <ShieldAlert className="text-fg-2 mt-px shrink-0" size={16} />
          <p className="text-fg-2">
            <span className="text-fg font-medium">Safe mode is on.</span> No
            mods and no theme.css were loaded. Quit and open Not Grok Bot again,
            without holding Option, to load them.
          </p>
        </div>
      ) : null}
      <Group caption="Mods run with full access to your Mac. Only add mods you trust.">
        {mods.length === 0 && (
          <Row className="text-fg-3 justify-center text-center">
            No mods yet. Ask the Modder bot for one, or add a folder to mods/.
          </Row>
        )}
        {mods.map((mod) => (
          <ModRow key={mod.folder} mod={mod} safeMode={safeMode} />
        ))}
      </Group>
      <Group
        caption={
          <>
            Mods and theme.css live in{" "}
            <span className="selectable font-mono">{home}</span>. Saves apply at
            once; AGENTS.md there explains how.
          </>
        }
      >
        <Row onClick={() => void api.openModsFolder()}>
          <FolderOpen className="text-fg-2" size={16} />
          <span className="flex-1">Open mods folder</span>
        </Row>
        <Row
          onClick={async () => {
            setReloading(true);
            await api.reloadMods();
            setReloading(false);
          }}
        >
          <RotateCw
            className={cx("text-fg-2", reloading && "animate-spin")}
            size={16}
          />
          <span className="flex-1">Reload mods</span>
        </Row>
      </Group>
    </>
  );
}

/** Panel Markdown: like chat Markdown, plus mod: links that run the mod's commands. */
function PanelMarkdown({
  text,
  onCommand,
}: {
  text: string;
  onCommand: (id: string) => void;
}) {
  return (
    <div className="prose-chat selectable">
      <ReactMarkdown
        components={{
          a: ({ href = "", children }) =>
            href.startsWith(COMMAND_LINK) ? (
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  onCommand(href.slice(COMMAND_LINK.length));
                }}
              >
                {children}
              </a>
            ) : (
              <a href={href} rel="noreferrer" target="_blank">
                {children}
              </a>
            ),
        }}
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) =>
          url.startsWith(COMMAND_LINK) ? url : defaultUrlTransform(url)
        }
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

type Rendered = { markdown: string } | { error: string };

function PanelCard({ panel, botId }: { panel: ModPanelInfo; botId: string }) {
  // A new version of the mod may render differently.
  const loadedAt = useMods(
    (state) => state.mods.find((mod) => mod.folder === panel.mod)?.loadedAt
  );
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [busy, setBusy] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a reload of the mod is a refresh trigger.
  const render = useCallback(async () => {
    setBusy(true);
    setRendered(await api.renderModPanel(panel.mod, panel.id, botId));
    setBusy(false);
  }, [panel.mod, panel.id, botId, loadedAt]);

  useEffect(() => {
    void render();
  }, [render]);

  const runCommand = async (id: string) => {
    const result = await api.runModCommand(panel.mod, id, botId);
    if ("error" in result) {
      setRendered(result);
      return;
    }
    await render();
  };

  return (
    <section
      className="ring-line mb-3 overflow-hidden rounded-xl ring-1"
      data-testid={`mod-panel-${panel.mod}-${panel.id}`}
    >
      <header className="bg-surface flex h-9 items-center gap-2 pr-1 pl-3 text-[12.5px]">
        <span className="min-w-0 flex-1 truncate font-medium">
          {panel.title}
        </span>
        <span className="text-fg-3 shrink-0">{panel.modName}</span>
        <IconButton
          className="size-7"
          label={`Refresh ${panel.title}`}
          onClick={() => void render()}
        >
          <RotateCw className={cx(busy && "animate-spin")} size={13} />
        </IconButton>
      </header>
      <div className="px-3.5 py-3 text-[13px] leading-[1.5]">
        {rendered === null ? (
          <span className="text-fg-3">Loading…</span>
        ) : "error" in rendered ? (
          <p className="selectable text-danger">{rendered.error}</p>
        ) : rendered.markdown.trim() ? (
          <PanelMarkdown
            onCommand={(id) => void runCommand(id)}
            text={rendered.markdown}
          />
        ) : (
          <span className="text-fg-3">Nothing to show.</span>
        )}
      </div>
    </section>
  );
}

/** The Mods tab of a bot's computer: every running mod's panels, rendered for that bot. */
export function ModPanels({ botId }: { botId: string }) {
  const panels = useMods((state) => state.panels);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-6">
      {panels.map((panel) => (
        <PanelCard
          botId={botId}
          key={`${panel.mod}/${panel.id}`}
          panel={panel}
        />
      ))}
    </div>
  );
}
