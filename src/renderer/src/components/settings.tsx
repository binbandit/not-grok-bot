import {
  Bot as BotIcon,
  Cable,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Database,
  FolderOpen,
  KeyRound,
  Loader2,
  Plus,
  Puzzle,
  ScrollText,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Trash2,
  User,
  X,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { useEffect, useState } from "react";
import { BackgroundSettings } from "@/components/always-on";
import { Developer } from "@/components/developer";
import { confirmWithOption } from "@/components/dialog";
import { BotBubble, UserBubble } from "@/components/messages";
import { addBuiltIn, SlotEntryView } from "@/components/mod-ui";
import { ModelsSetup } from "@/components/models";
import { ModsSettings } from "@/components/mods";
import { TeamPlans } from "@/components/plans";
import {
  Button,
  Chip,
  cx,
  Field,
  Group,
  IconButton,
  inputClass,
  Row,
  Segmented,
  Toggle,
  textareaClass,
  useEscape,
} from "@/components/ui";
import { PhotoField } from "@/components/user-photo";
import { api } from "@/lib/bridge";
import { useSlot } from "@/lib/mod-ui";
import type { SettingsTab } from "@/lib/store";
import { actions, useStore } from "@/lib/store";
import type { ConnectorDraft, DataInfo, HostSkillsInfo } from "@/shared/api";
import type { BotItem, Connector, UserItem } from "@/shared/types";

const KEY_VALUE_SEPARATOR = /[:=]/u;
const WHITESPACE = /\s+/u;

/** The notches on the Text size slider, as a share of the standard size (14.5px bubbles). */
const TEXT_SIZES = [0.86, 0.93, 1, 1.07, 1.14, 1.24, 1.38];

/** The notch for a saved size; anything in between snaps to the nearest. */
function notchFor(size: number) {
  const distances = TEXT_SIZES.map((step) => Math.abs(step - size));
  return distances.indexOf(Math.min(...distances));
}

const SAMPLE_QUESTION: UserItem = {
  kind: "user",
  id: "text-size-question",
  conversationId: "",
  createdAt: 0,
  text: "How did signups do this week?",
  attachments: [],
};
const SAMPLE_REPLY: BotItem = {
  kind: "bot",
  id: "text-size-reply",
  conversationId: "",
  createdAt: 0,
  botId: "",
  text: "Up **18%** on last week. Most came from the new referral link.",
};

/** A slider over a sample exchange, which takes each size as the slider moves. */
function TextSize({ id }: { id: string }) {
  const saved = useStore((state) => state.settings.textSize);
  const [notch, setNotch] = useState(() => notchFor(saved));
  const last = TEXT_SIZES.length - 1;
  return (
    <div className="bg-surface overflow-hidden rounded-2xl">
      <div
        aria-hidden
        className="bg-bg ring-line m-1.5 flex flex-col gap-2.5 rounded-[10px] px-4 py-4 ring-1"
        data-testid="text-size-preview"
      >
        <UserBubble item={SAMPLE_QUESTION} />
        <div className="flex">
          <BotBubble item={SAMPLE_REPLY} />
        </div>
      </div>
      <div className="flex h-12 items-center gap-3 px-4">
        <span aria-hidden className="text-fg-2 w-3 text-center text-[12px]">
          A
        </span>
        <div className="relative flex h-full flex-1 items-center">
          {/* The track and its notches sit under the native input, which only draws the knob. */}
          <span className="bg-fg-3/35 absolute inset-x-[11px] h-1 rounded-full" />
          {TEXT_SIZES.map((step, index) => (
            <span
              className="bg-fg-3/60 absolute h-2.5 w-0.5 -translate-x-1/2 rounded-full"
              key={step}
              style={{ left: `calc(11px + (100% - 22px) * ${index / last})` }}
            />
          ))}
          <input
            aria-valuetext={`${Math.round((TEXT_SIZES[notch] ?? 1) * 100)}%`}
            className="text-size-slider relative w-full"
            id={id}
            max={last}
            min={0}
            onChange={(event) => {
              const next = Number(event.target.value);
              setNotch(next);
              void api.saveSettings({ textSize: TEXT_SIZES[next] ?? 1 });
            }}
            step={1}
            type="range"
            value={notch}
          />
        </div>
        <span aria-hidden className="text-fg-2 w-3 text-center text-[18px]">
          A
        </span>
      </div>
    </div>
  );
}

function General() {
  const settings = useStore((state) => state.settings);
  const workspaceDir = useStore((state) => state.workspaceDir);
  const [name, setName] = useState(settings.userName);
  return (
    <>
      <PhotoField />
      <Field
        hint="Your bots use this when they talk about you."
        label="Your name"
      >
        {(id) => (
          <input
            className={inputClass}
            id={id}
            onBlur={() => void api.saveSettings({ userName: name.trim() })}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        )}
      </Field>
      <Field label="Appearance">
        {() => (
          <Segmented
            onChange={(theme) => void api.saveSettings({ theme })}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
            value={settings.theme}
          />
        )}
      </Field>
      <Field label="Text size">{(id) => <TextSize id={id} />}</Field>
      <Field
        hint="Bots keep files here. Everything they download lands in downloads/."
        label="Workspace"
      >
        {() => (
          <div className="flex items-center gap-2">
            <code className="selectable bg-surface min-w-0 flex-1 truncate rounded-xl px-3 py-2.5 text-[12px]">
              {workspaceDir}
            </code>
            <Button onClick={() => void api.revealInFinder(workspaceDir)}>
              Show
            </Button>
          </div>
        )}
      </Field>
      <BackgroundSettings />
    </>
  );
}

function Permissions() {
  const policy = useStore((state) => state.settings.commandPolicy);
  const rules = useStore((state) => state.approvalRules);
  const projects = useStore((state) => state.projects);
  return (
    <>
      <Group
        caption="Bots run commands in a terminal on this Mac, starting in the workspace folder."
        title="Commands on this Mac"
      >
        <Row>
          <span className="flex-1">Running commands</span>
          <Segmented
            onChange={(commandPolicy) =>
              void api.saveSettings({ commandPolicy })
            }
            options={[
              { value: "ask", label: "Ask every time" },
              { value: "allow", label: "Always allow" },
            ]}
            value={policy}
          />
        </Row>
      </Group>
      <Group
        caption="Saved when you choose “Always allow” on an approval. Each covers one command (like git commit) with plain arguments, for the bots it was saved for."
        title="Always allowed"
      >
        {rules.length === 0 && (
          <Row className="text-fg-3 justify-center">No saved rules</Row>
        )}
        {rules.map((rule) => (
          <Row key={rule.id}>
            <KeyRound className="text-fg-3" size={15} />
            <span className="flex-1">
              <code className="font-mono text-[12.5px]">{rule.match}</code>
              <span className="text-fg-3 block text-[12px]">
                {rule.scope
                  ? `Bots in ${projects.find((project) => project.id === rule.scope)?.name ?? "a removed project"}`
                  : "Bots outside projects"}
              </span>
            </span>
            <IconButton
              className="text-fg-3 size-7"
              label="Remove rule"
              onClick={() => void api.deleteApprovalRule(rule.id)}
            >
              <X size={14} />
            </IconButton>
          </Row>
        ))}
      </Group>
    </>
  );
}

const pairs = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .map((line) => line.split(KEY_VALUE_SEPARATOR))
      .filter(([key, ...rest]) => key?.trim() && rest.length > 0)
      .map(([key, ...rest]) => [key?.trim() ?? "", rest.join(":").trim()])
  );
const unpairs = (record: Record<string, string>, separator: string) =>
  Object.entries(record)
    .map(([key, value]) => `${key}${separator}${value}`)
    .join("\n");

function ConnectorEditor({
  connector,
  onDone,
}: {
  connector: Connector | null;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<Connector["kind"]>(
    connector?.kind ?? "http"
  );
  const [name, setName] = useState(connector?.name ?? "");
  const [description, setDescription] = useState(connector?.description ?? "");
  const [url, setUrl] = useState(
    connector?.kind === "http" ? connector.url : ""
  );
  const [headers, setHeaders] = useState(
    connector?.kind === "http" ? unpairs(connector.headers, ": ") : ""
  );
  const [command, setCommand] = useState(
    connector?.kind === "stdio"
      ? [connector.command, ...connector.args].join(" ")
      : ""
  );
  const [env, setEnv] = useState(
    connector?.kind === "stdio" ? unpairs(connector.env, "=") : ""
  );
  const [result, setResult] = useState<string | null>(null);

  const draft = (): ConnectorDraft => {
    if (kind === "http") {
      return {
        kind,
        name: name.trim(),
        description: description.trim(),
        url: url.trim(),
        headers: pairs(headers),
      };
    }
    const [program = "", ...args] = command.trim().split(WHITESPACE);
    return {
      kind,
      name: name.trim(),
      description: description.trim(),
      command: program,
      args,
      env: pairs(env),
    };
  };

  return (
    <div>
      <button
        className="text-link mb-3 text-[13px]"
        onClick={onDone}
        type="button"
      >
        ‹ Connectors
      </button>
      <Field label="Name">
        {(id) => (
          <input
            className={inputClass}
            id={id}
            onChange={(event) => setName(event.target.value)}
            placeholder="Google Calendar"
            value={name}
          />
        )}
      </Field>
      <Field label="What it's for">
        {(id) => (
          <input
            className={inputClass}
            id={id}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="List, search and create events"
            value={description}
          />
        )}
      </Field>
      <Field label="Type">
        {() => (
          <Segmented
            onChange={setKind}
            options={[
              { value: "http", label: "Remote (URL)" },
              { value: "stdio", label: "Local (command)" },
            ]}
            value={kind}
          />
        )}
      </Field>
      {kind === "http" ? (
        <>
          <Field label="MCP server URL">
            {(id) => (
              <input
                className={`${inputClass} font-mono text-[12.5px]`}
                id={id}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://mcp.example.com/mcp"
                value={url}
              />
            )}
          </Field>
          <Field
            hint="One per line, e.g. Authorization: Bearer …"
            label="Headers"
          >
            {(id) => (
              <textarea
                className={`${textareaClass} font-mono text-[12.5px]`}
                id={id}
                onChange={(event) => setHeaders(event.target.value)}
                rows={3}
                value={headers}
              />
            )}
          </Field>
        </>
      ) : (
        <>
          <Field label="Command">
            {(id) => (
              <input
                className={`${inputClass} font-mono text-[12.5px]`}
                id={id}
                onChange={(event) => setCommand(event.target.value)}
                placeholder="npx -y @modelcontextprotocol/server-memory"
                value={command}
              />
            )}
          </Field>
          <Field hint="One per line, e.g. API_TOKEN=…" label="Environment">
            {(id) => (
              <textarea
                className={`${textareaClass} font-mono text-[12.5px]`}
                id={id}
                onChange={(event) => setEnv(event.target.value)}
                rows={3}
                value={env}
              />
            )}
          </Field>
        </>
      )}
      {result ? (
        <p className="selectable bg-surface text-fg-2 mt-4 rounded-xl px-3 py-2 text-[12.5px]">
          {result}
        </p>
      ) : null}
      <div className="mt-5 flex gap-2">
        <Button
          onClick={async () => {
            setResult("Connecting…");
            const outcome = await api.testConnector(draft());
            setResult(
              outcome.ok
                ? `Connected. ${outcome.tools.length} tools: ${outcome.tools.join(", ")}`
                : `Couldn't connect: ${outcome.error}`
            );
          }}
        >
          Test
        </Button>
        {connector ? (
          <Button
            onClick={() => {
              void api.deleteConnector(connector.id);
              onDone();
            }}
            variant="danger"
          >
            Delete
          </Button>
        ) : null}
        <div className="flex-1" />
        <Button
          disabled={
            !name.trim() || (kind === "http" ? !url.trim() : !command.trim())
          }
          onClick={async () => {
            await api.saveConnector(connector?.id ?? null, draft());
            onDone();
          }}
          variant="primary"
        >
          Save
        </Button>
      </div>
    </div>
  );
}

function Connectors() {
  const connectors = useStore((state) => state.connectors);
  const [editing, setEditing] = useState<Connector | "new" | null>(null);
  if (editing) {
    return (
      <ConnectorEditor
        connector={editing === "new" ? null : editing}
        onDone={() => setEditing(null)}
      />
    );
  }
  return (
    <Group caption="Connectors give bots more tools, such as GitHub, Linear or a database, through any MCP server. Turn one on for a bot in its details.">
      {connectors.map((connector) => (
        <Row key={connector.id} onClick={() => setEditing(connector)}>
          <Cable className="text-fg-2" size={16} />
          <span className="flex-1">
            <span className="block">{connector.name}</span>
            <span className="text-fg-3 block truncate text-[12px]">
              {connector.kind === "http"
                ? connector.url
                : [connector.command, ...connector.args].join(" ")}
            </span>
          </span>
          <ChevronRight className="text-fg-3" size={16} />
        </Row>
      ))}
      <Row className="text-link" onClick={() => setEditing("new")}>
        <Plus size={16} /> Add connector
      </Row>
    </Group>
  );
}

function Skills() {
  const skills = useStore((state) => state.skills);
  const builtin = useStore((state) => state.builtinSkills);
  return (
    <>
      <Group caption="A skill is a recipe for a task, such as how you file expenses. Cite one with / in any chat and the bot follows it. Teach one by recording a task in a bot's computer view. Built-in skills come with the app, for tools installed on this Mac.">
        {/* They ship with the app, so they're read, not edited. A saved skill, or one on this Mac that's on, takes over its name. */}
        {builtin.map((skill) => (
          <Row data-testid="builtin-skill" key={skill.id}>
            <Sparkles className="text-fg-2" size={16} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                {skill.name}
                <Chip>Built in</Chip>
              </span>
              <span className="text-fg-3 block truncate text-[12px]">
                {skill.description}
              </span>
            </span>
          </Row>
        ))}
        {skills.map((skill) => (
          <Row
            key={skill.id}
            onClick={() =>
              actions.openModal({ kind: "skill", skillId: skill.id })
            }
          >
            <Sparkles className="text-fg-2" size={16} />
            <span className="min-w-0 flex-1">
              <span className="block">{skill.name}</span>
              <span className="text-fg-3 block truncate text-[12px]">
                {skill.description}
              </span>
            </span>
            <ChevronRight className="text-fg-3" size={16} />
          </Row>
        ))}
        <Row
          className="text-link"
          onClick={() => actions.openModal({ kind: "skill", skillId: null })}
        >
          <Plus size={16} /> New skill
        </Row>
      </Group>
      <HostSkills />
    </>
  );
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Skills other agent tools installed on this Mac. Off until turned on; Settings keeps their names. */
function HostSkills() {
  const on = useStore((state) => state.settings.hostSkills);
  const [found, setFound] = useState<HostSkillsInfo | null>(null);
  // Looks again whenever the tab opens, so a skill installed since shows up.
  useEffect(() => {
    void api.hostSkills().then(setFound);
  }, []);
  if (!found) {
    return null;
  }
  const isOn = (name: string) => on.some((each) => sameName(each, name));
  const save = (hostSkills: string[]) => void api.saveSettings({ hostSkills });
  const allOn = found.skills.every((skill) => isOn(skill.name));
  return (
    <Group
      caption="Skills you installed for other agent tools, like Claude Code and Codex. Bots see only the ones you turn on, and run their scripts like any other command. A saved skill with the same name comes first."
      title="Skills on this Mac"
    >
      {found.skills.length === 0 && found.skipped.length === 0 ? (
        <Row className="text-fg-3 justify-center text-center">
          No skills in ~/.claude/skills, ~/.agents/skills or other agent tools'
          folders.
        </Row>
      ) : null}
      {found.skills.map((skill) => (
        <Row data-testid="host-skill" key={skill.path}>
          <Sparkles className="text-fg-2 shrink-0" size={16} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="max-w-[60%] shrink-0 truncate">
                {skill.name}
              </span>
              <span
                className="text-fg-3 min-w-0 truncate text-[12px]"
                title={skill.path}
              >
                {skill.path}
              </span>
            </span>
            <span
              className="text-fg-3 block truncate text-[12px]"
              title={skill.description}
            >
              {skill.description}
            </span>
          </span>
          <IconButton
            label="Show in Finder"
            onClick={() => void api.openHostSkill(skill.name)}
          >
            <FolderOpen className="text-fg-2" size={16} />
          </IconButton>
          <Toggle
            checked={isOn(skill.name)}
            label={skill.name}
            onChange={(next) =>
              save(
                next
                  ? [...on, skill.name]
                  : on.filter((each) => !sameName(each, skill.name))
              )
            }
          />
        </Row>
      ))}
      {found.skipped.map((skipped) => (
        <Row data-testid="skipped-host-skill" key={skipped.path}>
          <CircleAlert className="text-fg-3 shrink-0" size={16} />
          <span className="min-w-0 flex-1">
            <span className="text-fg-2 block truncate">{skipped.path}</span>
            <span className="text-fg-3 block text-[12px]">
              Can't use it. {skipped.reason}
            </span>
          </span>
        </Row>
      ))}
      {found.skills.length > 1 ? (
        <Row
          className="text-link"
          onClick={() =>
            save(allOn ? [] : found.skills.map((skill) => skill.name))
          }
        >
          <CheckCheck size={16} /> {allOn ? "Turn all off" : "Use all"}
        </Row>
      ) : null}
    </Group>
  );
}

function Data() {
  const [info, setInfo] = useState<DataInfo | null>(null);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    void api.dataInfo().then(setInfo);
  }, []);

  const deleteAll = async () => {
    const answer = await confirmWithOption({
      title: "Delete all data?",
      message:
        "Every bot, chat and setting goes, along with your keys and sign-ins. Not Grok Bot then starts over. This can't be undone.",
      option: "Also delete the files in the Computer folder",
      confirmLabel: "Delete",
      danger: true,
    });
    if (answer) {
      setDeleting(true);
      // The app relaunches once it's done, so this never comes back.
      await api.deleteAllData({ computerFiles: answer.checked });
    }
  };

  return (
    <>
      <Group caption="Chats, settings, the Computer folder and task bot worktrees all live here.">
        <Row onClick={() => void api.openDataFolder()}>
          <FolderOpen className="text-fg-2" size={16} />
          <span className="min-w-0 flex-1">
            <span className="block">Open data folder</span>
            <span className="text-fg-3 block truncate text-[12px]">
              {info?.dataDir ?? "\u00a0"}
            </span>
          </span>
        </Row>
        <Row onClick={() => void api.revealLogs()}>
          <ScrollText className="text-fg-2" size={16} />
          <span className="min-w-0 flex-1">
            <span className="block">Reveal logs</span>
            <span className="text-fg-3 block truncate text-[12px]">
              Errors and app events, never what's said in chats
            </span>
          </span>
        </Row>
      </Group>
      <Group title="About">
        <Row>
          <span className="flex-1">Version</span>
          <span className="selectable text-fg-2">{info?.version}</span>
        </Row>
      </Group>
      <Group caption="Deletes every bot, chat, routine, memory, skill, connector and setting, your gateway key and ChatGPT sign-in, and the logins on the bots' browser. Task bots' worktrees and branches go too; your repos are otherwise untouched.">
        <Row
          className="text-danger justify-center"
          onClick={deleting ? undefined : () => void deleteAll()}
        >
          {deleting ? (
            <>
              <Loader2 className="animate-spin" size={15} /> Deleting…
            </>
          ) : (
            "Delete all data…"
          )}
        </Row>
      </Group>
    </>
  );
}

const closeModals = () => actions.openModal(null);
const backToSkills = () =>
  actions.openModal({ kind: "settings", tab: "skills" });

function ModelsTab() {
  return (
    <>
      <ModelsSetup submitLabel="Save" withLightModel />
      <div className="mt-8">
        <TeamPlans />
      </div>
    </>
  );
}

/**
 * The app's own tabs sit in the settings.tabs slot just as mods' tabs do,
 * ordered 10 to 80; mods' come after unless they pick an order.
 */
const BUILT_IN_TABS: {
  key: SettingsTab;
  title: string;
  icon: ReactNode;
  value: ComponentType;
}[] = [
  {
    key: "general",
    title: "General",
    icon: <User size={15} />,
    value: General,
  },
  {
    key: "models",
    title: "Models",
    icon: <BotIcon size={15} />,
    value: ModelsTab,
  },
  {
    key: "permissions",
    title: "Permissions",
    icon: <ShieldCheck size={15} />,
    value: Permissions,
  },
  {
    key: "connectors",
    title: "Connectors",
    icon: <Cable size={15} />,
    value: Connectors,
  },
  {
    key: "skills",
    title: "Skills",
    icon: <Sparkles size={15} />,
    value: Skills,
  },
  {
    key: "mods",
    title: "Mods",
    icon: <Puzzle size={15} />,
    value: ModsSettings,
  },
  { key: "data", title: "Data", icon: <Database size={15} />, value: Data },
  {
    key: "developer",
    title: "Developer",
    icon: <SquareTerminal size={15} />,
    value: Developer,
  },
];
const removeBuiltInTabs = BUILT_IN_TABS.map((tab, index) =>
  addBuiltIn("settings.tabs", { ...tab, order: (index + 1) * 10 })
);
import.meta.hot?.dispose(() => {
  for (const remove of removeBuiltInTabs) {
    remove();
  }
});

/** `tab` is a built-in tab's key, or a mod tab's key or title. */
export function SettingsModal({ tab: initial = "general" }: { tab?: string }) {
  const tabs = useSlot("settings.tabs");
  const [picked, setPicked] = useState(initial);
  const current =
    tabs.find(
      (entry) =>
        entry.key === picked ||
        entry.title?.toLowerCase() === picked.toLowerCase()
    ) ?? tabs[0];
  const close = closeModals;
  useEscape(close);
  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-6">
      <button
        aria-label="Close"
        className="absolute inset-0 cursor-default"
        onClick={close}
        type="button"
      />
      <div
        className="animate-rise bg-raised shadow-float ring-line relative flex h-[min(640px,100%)] w-[min(860px,100%)] overflow-hidden rounded-[22px] ring-1"
        role="dialog"
      >
        <nav className="border-line bg-sidebar flex w-[210px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r p-3">
          <div className="mb-3 flex items-center gap-2 px-1">
            <IconButton
              className="bg-surface"
              label="Close settings"
              onClick={close}
            >
              <X size={16} />
            </IconButton>
            <span className="text-[15px] font-semibold">Settings</span>
          </div>
          {tabs.map((entry) => (
            <button
              aria-current={entry === current ? "page" : undefined}
              className={cx(
                "flex h-9 shrink-0 items-center gap-2.5 rounded-xl px-3 text-left text-[13.5px] transition",
                entry === current
                  ? "bg-surface font-medium"
                  : "text-fg-2 hover:bg-surface/60 hover:text-fg"
              )}
              key={entry.key}
              onClick={() => setPicked(entry.key)}
              type="button"
            >
              {entry.icon ?? <Puzzle size={15} />}
              <span className="truncate">{entry.title}</span>
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto p-6">
          <h2 className="mb-5 text-[20px] font-semibold">{current?.title}</h2>
          {current ? (
            <SlotEntryView
              entry={current}
              key={current.key}
              props={{}}
              where="slot settings.tabs"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function SkillModal({ skillId }: { skillId: string | null }) {
  const skill = useStore((state) =>
    state.skills.find((candidate) => candidate.id === skillId)
  );
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [body, setBody] = useState(skill?.body ?? "");
  const close = backToSkills;
  useEscape(closeModals);
  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-6">
      <div
        className="animate-rise bg-raised shadow-float ring-line relative flex max-h-full w-[640px] flex-col overflow-hidden rounded-[22px] ring-1"
        role="dialog"
      >
        <div className="flex h-14 shrink-0 items-center gap-2 px-4">
          <IconButton
            className="bg-surface"
            label="Close"
            onClick={() => actions.openModal(null)}
          >
            <X size={16} />
          </IconButton>
          <span className="flex-1 text-center text-[15px] font-semibold">
            {skill ? "Skill" : "New skill"}
          </span>
          <Button
            disabled={!(name.trim() && body.trim())}
            onClick={async () => {
              await api.saveSkill(skillId, {
                name: name.trim(),
                description: description.trim(),
                body,
              });
              close();
            }}
            size="sm"
            variant="primary"
          >
            Save
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          <Field label="Name">
            {(id) => (
              <input
                className={inputClass}
                id={id}
                onChange={(event) => setName(event.target.value)}
                placeholder="Export weekly signups"
                value={name}
              />
            )}
          </Field>
          <Field label="When to use it">
            {(id) => (
              <input
                className={inputClass}
                id={id}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Every Monday, or when asked for signup numbers"
                value={description}
              />
            )}
          </Field>
          <Field label="Steps">
            {(id) => (
              <textarea
                className={`${textareaClass} font-mono text-[12.5px]`}
                id={id}
                onChange={(event) => setBody(event.target.value)}
                rows={14}
                value={body}
              />
            )}
          </Field>
          {skill && (
            <Button
              className="mt-4"
              onClick={() => {
                void api.deleteSkill(skill.id);
                close();
              }}
              variant="danger"
            >
              <Trash2 size={14} /> Delete skill
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
