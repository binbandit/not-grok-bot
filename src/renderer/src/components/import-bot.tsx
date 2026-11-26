import {
  AlarmClock,
  Brain,
  Cpu,
  FolderOpen,
  HardDrive,
  Plug,
  Puzzle,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { confirmDialog } from "@/components/dialog";
import { BotAvatar, GroupAvatar, MarkGlyph } from "@/components/mark";
import { PackRow, plural } from "@/components/share-bot";
import {
  Button,
  Chip,
  Group,
  inputClass,
  Modal,
  Row,
  Toggle,
} from "@/components/ui";
import { api } from "@/lib/bridge";
import { describeCron } from "@/lib/format";
import { useMods } from "@/lib/mods";
import { openPackSheet } from "@/lib/packs";
import { actions, useStore } from "@/lib/store";
import { describeModel } from "@/shared/models";
import type { ImportedPack, OpenedPack, PackPreview } from "@/shared/packs";
import type { ModelRef, Settings } from "@/shared/types";

// Importing a bot pack: a preview of who the bot is and what it brings, the
// secrets its connectors need, and a look at its mods, which are someone
// else's code and arrive switched off.

export async function previewPack(
  opened: OpenedPack | { error: string } | null
) {
  if (!opened) {
    return;
  }
  if ("error" in opened) {
    await confirmDialog({
      title: "Couldn't open this pack",
      message: opened.error,
      cancellable: false,
    });
    return;
  }
  actions.openModal(null);
  openPackSheet({ kind: "import", opened });
}

/** New chat → Import a bot…: pick a .ngbbot file and preview it. */
export const importBotFromFile = async () => previewPack(await api.openPack());

/** Whether this Mac can think with a model as it is, so keeping it is the safe default. */
async function canUse(model: ModelRef, settings: Settings) {
  if (model.provider === "gateway") {
    return Boolean(settings.gateway.baseURL);
  }
  const status = await api.providerStatus(model.provider).catch(() => null);
  return status?.state === "ready";
}

/** The warning every pack with mods carries, here and in the review step. */
function ModWarning({ children }: { children: ReactNode }) {
  return (
    <div
      className="bg-surface mt-2 flex gap-3 rounded-2xl px-3.5 py-3 text-[13px]"
      data-testid="mod-warning"
    >
      <ShieldAlert className="text-danger mt-px shrink-0" size={16} />
      <p className="text-fg-2">{children}</p>
    </div>
  );
}

type Bot = PackPreview["bots"][number];

/** Several bots: their marks together, then one row each. */
function Members({ bots, title }: { bots: Bot[]; title: string }) {
  return (
    <>
      <div className="flex flex-col items-center pt-1 pb-5 text-center">
        <GroupAvatar
          members={bots.map((bot) => ({ id: bot.name, mark: bot.mark }))}
          size={72}
        />
        <div className="mt-3 text-[16px] font-semibold">{title}</div>
        <div className="text-fg-2 text-[13px]">
          {plural(bots.length, "bot")}
        </div>
      </div>
      <Group title="Members">
        {bots.map((bot) => (
          <PackRow
            detail={
              bot.renamedFrom
                ? `${bot.role ? `${bot.role} · ` : ""}renamed: you have a ${bot.renamedFrom}`
                : bot.role || undefined
            }
            icon={<BotAvatar mark={bot.mark} size={24} />}
            key={bot.name}
            title={bot.name}
          >
            {bot.lead ? <Chip>Chief</Chip> : null}
          </PackRow>
        ))}
      </Group>
    </>
  );
}

function BotSummary({ bot }: { bot: Bot }) {
  return (
    <>
      <div className="flex flex-col items-center pt-1 pb-5 text-center">
        <MarkGlyph mark={bot.mark} size={72} />
        <div className="mt-3 text-[16px] font-semibold">{bot.name}</div>
        {bot.role ? (
          <div className="text-fg-2 text-[13px]">{bot.role}</div>
        ) : null}
        {bot.renamedFrom ? (
          <div className="text-fg-3 mt-1 text-[12px]">
            You already have a {bot.renamedFrom}, so this one is {bot.name}.
          </div>
        ) : null}
      </div>
      {bot.instructions.trim() ? (
        <Group title="Instructions">
          <p className="selectable text-fg-2 line-clamp-5 px-3.5 py-2.5 text-[13px] whitespace-pre-wrap">
            {bot.instructions.trim()}
          </p>
        </Group>
      ) : null}
    </>
  );
}

function SecretFields({
  connector,
  values,
  onChange,
}: {
  connector: PackPreview["connectors"][number];
  values: Record<string, string>;
  onChange: (id: string, value: string) => void;
}) {
  return (
    <Group
      caption="Only stored on this Mac. Leave one blank to fill it in later in Settings → Connectors."
      title={`${connector.name} needs`}
    >
      {connector.secrets.map((secret) => (
        <label
          className="not-last:border-line block px-3.5 py-2.5 not-last:border-b"
          key={secret.id}
        >
          <span className="text-fg-2 mb-1.5 block text-[12.5px]">
            {secret.label}
          </span>
          <input
            autoComplete="off"
            className={`${inputClass} bg-raised font-mono`}
            onChange={(event) => onChange(secret.id, event.target.value)}
            placeholder="Paste yours here"
            spellCheck={false}
            type="password"
            value={values[secret.id] ?? ""}
          />
        </label>
      ))}
    </Group>
  );
}

export function ImportSheet({ opened }: { opened: OpenedPack }) {
  const { preview: pack } = opened;
  const settings = useStore((state) => state.settings);
  const [secrets, setSecrets] = useState<
    Record<string, Record<string, string>>
  >({});
  const model = pack.bots.find((bot) => bot.model)?.model ?? null;
  const [keepModel, setKeepModel] = useState(false);
  const [homeFolder, setHomeFolder] = useState(false);
  const [busy, setBusy] = useState(false);

  // Keeping its model is the default only when this Mac can think with it. Decided once, as the pack opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: later settings changes don't reopen the question.
  useEffect(() => {
    let live = true;
    if (model) {
      void canUse(model, settings).then(
        (usable) => live && setKeepModel(usable)
      );
    }
    return () => {
      live = false;
    };
  }, []);

  const close = () => openPackSheet(null);
  const [first] = pack.bots;
  const several = pack.bots.length > 1;
  const wantsHome = pack.bots.some((bot) => bot.homeFolder);
  const routines = pack.bots.flatMap((bot) =>
    bot.routines.map((routine) => ({
      ...routine,
      bot: bot.name,
      key: `${bot.name}/${routine.name}`,
    }))
  );
  const memories = pack.bots.reduce((sum, bot) => sum + bot.memories, 0);

  const add = async () => {
    setBusy(true);
    const imported = await api.importPack(opened.text, {
      secrets,
      keepModel,
      homeFolder,
    });
    setBusy(false);
    // A team's repo picker was cancelled: the preview stays.
    if (!imported) {
      return;
    }
    if ("error" in imported) {
      await confirmDialog({
        title: "Couldn't import the pack",
        message: imported.error,
        cancellable: false,
      });
      return;
    }
    await actions.select(imported.conversationId);
    if (imported.mods.length > 0) {
      openPackSheet({
        kind: "review",
        imported,
        botName: first?.name ?? "the bot",
      });
    } else {
      close();
    }
  };

  return (
    <Modal
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button onClick={close}>Cancel</Button>
          <Button disabled={busy} onClick={() => void add()} variant="primary">
            {pack.team
              ? "Pick its repo…"
              : several
                ? `Add ${plural(pack.bots.length, "bot")} to the team`
                : `Add ${first?.name ?? "it"} to the team`}
          </Button>
        </div>
      }
      onClose={close}
      title={several ? "Import a team" : "Import a bot"}
      width={500}
    >
      <div data-testid="import-sheet">
        {several || !first ? (
          <Members
            bots={pack.bots}
            title={pack.team ? `The ${pack.team.repo} team` : "A team"}
          />
        ) : (
          <BotSummary bot={first} />
        )}
        {pack.team ? (
          <p className="text-fg-3 mt-1.5 px-3 text-[12px]">
            It joins a git repo you pick, and {pack.team.repo} in its
            instructions becomes that repo's name. A repo that already has a
            chief keeps it, and the teammates join it.
          </p>
        ) : null}

        <Group title="It brings">
          {routines.map((routine) => (
            <PackRow
              detail={
                several
                  ? `${describeCron(routine.cron)} · ${routine.bot}`
                  : describeCron(routine.cron)
              }
              icon={<AlarmClock size={16} />}
              key={routine.key}
              title={routine.name}
            >
              {routine.enabled ? null : <Chip>Off</Chip>}
            </PackRow>
          ))}
          {pack.skills.map((skill) => (
            <PackRow
              detail={
                skill.reused
                  ? "You already have this skill"
                  : skill.renamedFrom
                    ? `Skill, renamed: you have a different ${skill.renamedFrom}`
                    : skill.description || "Skill"
              }
              icon={<Sparkles size={16} />}
              key={skill.name}
              title={skill.name}
            />
          ))}
          {pack.connectors.map((connector) => (
            <PackRow
              detail={
                connector.reused
                  ? "Uses your connector to the same server"
                  : connector.target
              }
              icon={<Plug size={16} />}
              key={connector.key}
              title={connector.name}
            >
              {connector.secrets.length > 0 ? (
                <Chip>Needs {plural(connector.secrets.length, "secret")}</Chip>
              ) : null}
            </PackRow>
          ))}
          {memories > 0 ? (
            <PackRow
              icon={<Brain size={16} />}
              title={`Remembers ${plural(memories, "thing")}`}
            />
          ) : null}
          {model ? (
            <PackRow
              detail={
                keepModel
                  ? undefined
                  : "Off: it thinks with your team's default"
              }
              icon={<Cpu size={16} />}
              title={`Thinks with ${describeModel(model)}`}
            >
              <Toggle
                checked={keepModel}
                label="Keep its model"
                onChange={setKeepModel}
              />
            </PackRow>
          ) : null}
          {wantsHome ? (
            <PackRow
              detail="It could write mods there, which run with full access to your Mac"
              icon={<HardDrive size={16} />}
              title="Work in the app's home folder"
            >
              <Toggle
                checked={homeFolder}
                label="Work in the app's home folder"
                onChange={setHomeFolder}
              />
            </PackRow>
          ) : null}
          {routines.length +
            pack.skills.length +
            pack.connectors.length +
            memories ===
            0 &&
          !model &&
          !wantsHome ? (
            <Row className="text-fg-3 justify-center">
              Just itself: no routines, skills or connectors
            </Row>
          ) : null}
        </Group>

        {pack.mods.length > 0 ? (
          <>
            <Group title="Mods">
              {pack.mods.map((mod) => (
                <PackRow
                  detail={
                    mod.reused
                      ? `Already in mods/${mod.folder}`
                      : `${plural(mod.files, "file")} · into mods/${mod.folder}`
                  }
                  icon={<Puzzle size={16} />}
                  key={mod.folder}
                  title={mod.name}
                >
                  {mod.reused ? null : <Chip>Off</Chip>}
                </PackRow>
              ))}
            </Group>
            <ModWarning>
              <span className="text-fg font-medium">
                Mods run code with full access to your Mac.
              </span>{" "}
              Someone else wrote these, so they arrive switched off. Review
              their code before you turn them on.
            </ModWarning>
          </>
        ) : null}
        {pack.connectors
          .filter((connector) => connector.secrets.length > 0)
          .map((connector) => (
            <SecretFields
              connector={connector}
              key={connector.key}
              onChange={(id, value) =>
                setSecrets((current) => ({
                  ...current,
                  [connector.key]: { ...current[connector.key], [id]: value },
                }))
              }
              values={secrets[connector.key] ?? {}}
            />
          ))}
      </div>
    </Modal>
  );
}

/** After an import that brought mods: open their folders, read the code, then turn them on. */
export function ModReviewSheet({
  imported,
  botName,
}: {
  imported: ImportedPack;
  botName: string;
}) {
  const live = useMods((state) => state.mods);
  const close = () => openPackSheet(null);
  return (
    <Modal
      footer={
        <div className="flex justify-end">
          <Button onClick={close} variant="primary">
            Done
          </Button>
        </div>
      }
      onClose={close}
      title="Review its mods"
      width={480}
    >
      <div data-testid="mod-review">
        <p className="text-fg-2 mb-3 px-1 text-[13px]">
          {botName} joined the team. Its mods are switched off.
        </p>
        <ModWarning>
          <span className="text-fg font-medium">
            They run with full access to your Mac.
          </span>{" "}
          Open each folder and read its code. Turn one on only if you trust it.
        </ModWarning>
        <Group>
          {imported.mods.map((mod) => {
            const enabled =
              live.find((candidate) => candidate.folder === mod.folder)
                ?.enabled ?? false;
            return (
              <Row key={mod.folder}>
                <Puzzle className="text-fg-2 shrink-0" size={16} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{mod.name}</span>
                  <span className="text-fg-2 block truncate font-mono text-[12px]">
                    mods/{mod.folder}
                  </span>
                </span>
                <Button
                  onClick={() => void api.revealMod(mod.folder)}
                  size="sm"
                >
                  <FolderOpen size={13} /> Open folder
                </Button>
                <Toggle
                  checked={enabled}
                  label={`Turn on ${mod.name}`}
                  onChange={(on) => void api.setModEnabled(mod.folder, on)}
                />
              </Row>
            );
          })}
        </Group>
        <p className="text-fg-3 mt-1.5 px-3 text-[12px]">
          You can turn them on or off any time in Settings → Mods.
        </p>
      </div>
    </Modal>
  );
}
