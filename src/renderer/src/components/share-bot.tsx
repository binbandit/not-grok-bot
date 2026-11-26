import {
  AlarmClock,
  Brain,
  FileText,
  Plug,
  Puzzle,
  Share,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { confirmDialog } from "@/components/dialog";
import { MarkGlyph } from "@/components/mark";
import { Button, Chip, Group, Modal, Row, Toggle } from "@/components/ui";
import { api } from "@/lib/bridge";
import { describeCron } from "@/lib/format";
import { openPackSheet } from "@/lib/packs";
import type { SharePlan } from "@/shared/packs";
import type { Bot } from "@/shared/types";

// "Share bot…": the bot as one .ngbbot file someone else can import. It
// carries who the bot is and what it does; secrets stay on this Mac.

export const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/** The row in a bot's details that opens the share sheet. */
export function ShareBotRow({ bot }: { bot: Bot }) {
  return (
    <Row onClick={() => openPackSheet({ kind: "share", botIds: [bot.id] })}>
      <Share className="text-fg-2" size={16} />
      <span className="flex-1">Share bot…</span>
    </Row>
  );
}

/** A row in the pack sheets: an icon, a line or two, and something on the right. */
export function PackRow({
  icon,
  title,
  detail,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Row>
      <span className="text-fg-2 shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        {detail ? (
          <span className="text-fg-2 line-clamp-2 block text-[12px]">
            {detail}
          </span>
        ) : null}
      </span>
      {children}
    </Row>
  );
}

function toggled(set: string[], id: string, on: boolean) {
  return on ? [...set, id] : set.filter((other) => other !== id);
}

export function ShareSheet({ botIds }: { botIds: string[] }) {
  const [plan, setPlan] = useState<SharePlan | null>(null);
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [modFolders, setModFolders] = useState<string[]>([]);
  const [includeMemories, setIncludeMemories] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void api.planShare(botIds).then((planned) => {
      if (!live) {
        return;
      }
      setPlan(planned);
      // What the bots cite is in; the human adds or drops the rest.
      setSkillIds(
        planned.skills.filter((skill) => skill.used).map((skill) => skill.id)
      );
      setModFolders(
        planned.mods.filter((mod) => mod.used).map((mod) => mod.folder)
      );
    });
    return () => {
      live = false;
    };
  }, [botIds]);

  const close = () => openPackSheet(null);
  const [bot] = plan?.bots ?? [];
  const memories = plan?.bots.reduce((sum, each) => sum + each.memories, 0);

  const save = async () => {
    setSaving(true);
    const saved = await api.sharePack({
      botIds,
      skillIds,
      modFolders,
      includeMemories,
    });
    setSaving(false);
    if (!saved) {
      return;
    }
    if ("error" in saved) {
      await confirmDialog({
        title: "Couldn't save the pack",
        message: saved.error,
        cancellable: false,
      });
      return;
    }
    close();
    const name = saved.path.split("/").at(-1) ?? saved.path;
    await confirmDialog({
      title: `Saved ${name}`,
      message:
        saved.leftOut.length > 0
          ? `Left out, for whoever imports it to fill in or do without: ${saved.leftOut.join("; ")}.`
          : "Nothing secret was in it, so nothing was left out.",
      confirmLabel: "Done",
      cancellable: false,
    });
  };

  return (
    <Modal
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button onClick={close}>Cancel</Button>
          <Button
            disabled={!bot || saving}
            onClick={() => void save()}
            variant="primary"
          >
            Save…
          </Button>
        </div>
      }
      onClose={close}
      title={bot ? `Share ${bot.name}` : "Share"}
      width={480}
    >
      {bot ? (
        <div data-testid="share-sheet">
          <div className="flex flex-col items-center pt-1 pb-5 text-center">
            <MarkGlyph mark={bot.mark} size={64} />
            <div className="mt-3 text-[16px] font-semibold">{bot.name}</div>
            {bot.role ? (
              <div className="text-fg-2 text-[13px]">{bot.role}</div>
            ) : null}
          </div>

          <Group title="In the pack">
            <PackRow
              detail="Its name, job, character and the model it thinks with"
              icon={<FileText size={16} />}
              title="Who it is and its instructions"
            />
            {bot.routines.map((routine) => (
              <PackRow
                detail={describeCron(routine.cron)}
                icon={<AlarmClock size={16} />}
                key={routine.name}
                title={routine.name}
              />
            ))}
            {bot.connectors.map((connector) => (
              <PackRow
                detail="Connector"
                icon={<Plug size={16} />}
                key={connector.name}
                title={connector.name}
              >
                {connector.secrets > 0 ? (
                  <Chip>{plural(connector.secrets, "secret")} left out</Chip>
                ) : null}
              </PackRow>
            ))}
          </Group>

          {plan && plan.skills.length > 0 ? (
            <Group
              caption={`Skills ${bot.name} cites are on. Any teammate can load them, so pick what helps.`}
              title="Skills"
            >
              {plan.skills.map((skill) => (
                <PackRow
                  detail={skill.description || undefined}
                  icon={<Sparkles size={16} />}
                  key={skill.id}
                  title={skill.name}
                >
                  <Toggle
                    checked={skillIds.includes(skill.id)}
                    label={skill.name}
                    onChange={(on) =>
                      setSkillIds((ids) => toggled(ids, skill.id, on))
                    }
                  />
                </PackRow>
              ))}
            </Group>
          ) : null}

          {plan && plan.mods.length > 0 ? (
            <Group
              caption="Mods are code. Whoever imports them gets them switched off, to review first."
              title="Mods"
            >
              {plan.mods.map((mod) => (
                <PackRow
                  detail={mod.description || undefined}
                  icon={<Puzzle size={16} />}
                  key={mod.folder}
                  title={mod.name}
                >
                  <Toggle
                    checked={modFolders.includes(mod.folder)}
                    label={mod.name}
                    onChange={(on) =>
                      setModFolders((folders) =>
                        toggled(folders, mod.folder, on)
                      )
                    }
                  />
                </PackRow>
              ))}
            </Group>
          ) : null}

          <Group
            caption={
              includeMemories
                ? "Its memory and its routines' notes go along."
                : "Off: it starts fresh with whoever imports it."
            }
          >
            <PackRow
              detail={
                memories ? plural(memories, "thing") : "Nothing saved yet"
              }
              icon={<Brain size={16} />}
              title="Include what it remembers"
            >
              <Toggle
                checked={includeMemories}
                label="Include what it remembers"
                onChange={setIncludeMemories}
              />
            </PackRow>
          </Group>

          <p className="text-fg-3 mt-5 flex gap-2 px-3 text-[12px]">
            <ShieldCheck className="mt-px shrink-0" size={14} />
            <span>
              Keys, tokens and anything that looks secret stay on this Mac.
              Whoever imports the pack fills in their own.
            </span>
          </p>
        </div>
      ) : null}
    </Modal>
  );
}
