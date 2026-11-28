import { Check, FolderGit2, Import, Plus, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { confirmDialog } from "@/components/dialog";
import { importBotFromFile } from "@/components/import-bot";
import { BotAvatar, MarkGlyph } from "@/components/mark";
import { TeammatePicker } from "@/components/teammate-picker";
import {
  Button,
  cx,
  Field,
  Group,
  inputClass,
  Modal,
  Row,
  textareaClass,
} from "@/components/ui";
import { api } from "@/lib/bridge";
import { actions, useStore } from "@/lib/store";
import { rank } from "@/lib/switcher";
import type { BotTemplate } from "@/shared/templates";
import { BOT_TEMPLATES } from "@/shared/templates";
import type { Mark, MarkColor } from "@/shared/types";
import { MARK_COLORS, MARK_SHAPES } from "@/shared/types";

export async function hireTemplate(template: BotTemplate) {
  const { conversation } = await api.createBot({
    name: template.name,
    role: template.role,
    instructions: template.instructions,
    mark: template.mark,
    workspace: template.workspace,
  });
  actions.openModal(null);
  await actions.select(conversation.id);
}

/** Past this many bots, the group picker gets a filter field. */
const FILTER_AFTER = 8;

/** Bots a group can have: task bots come and go with their task, so they're left out. */
const useGroupable = () =>
  useStore(useShallow((state) => state.bots.filter((bot) => !bot.task)));

/**
 * The team to pick a group chat from, opened from New chat's "Start a group
 * chat" row so it doesn't bury the rest of the sheet. A big team gets a filter.
 */
function GroupPicker() {
  const team = useGroupable();
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [filter, setFilter] = useState("");
  const toggle = (id: string) =>
    setPicked((current) =>
      current.includes(id)
        ? current.filter((other) => other !== id)
        : current.length < 6
          ? [...current, id]
          : current
    );
  // Found the way ⌘K finds them; the ones already picked stay in view.
  const shown = [
    ...team.filter((bot) => picked.includes(bot.id)),
    ...rank(
      team
        .filter((bot) => !picked.includes(bot.id))
        .map((bot) => ({ bot, title: bot.name, keywords: bot.role })),
      filter
    ).map(({ bot }) => bot),
  ];
  return (
    <Group
      caption="Pick 2 to 6 bots. The first one you pick answers when nobody is @mentioned."
      title="Group chat"
    >
      {team.length > FILTER_AFTER ? (
        <div className="border-line border-b p-2">
          <input
            autoFocus
            className={inputClass}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter bots"
            value={filter}
          />
        </div>
      ) : null}
      {shown.map((bot) => (
        <Row key={bot.id} onClick={() => toggle(bot.id)}>
          <BotAvatar mark={bot.mark} size={28} />
          <span className="flex-1">
            <span className="block font-medium">{bot.name}</span>
            <span className="text-fg-2 block text-[12px]">{bot.role}</span>
          </span>
          <span
            className={cx(
              "flex size-5 items-center justify-center rounded-full ring-1",
              picked.includes(bot.id)
                ? "bg-link text-white ring-link"
                : "ring-line"
            )}
          >
            {picked.includes(bot.id) && <Check size={12} strokeWidth={3} />}
          </span>
        </Row>
      ))}
      {shown.length === 0 ? (
        <Row className="text-fg-3 justify-center">
          No bot matches “{filter}”
        </Row>
      ) : null}
      {picked.length >= 2 && (
        <div className="border-line flex gap-2 border-t p-3">
          <input
            className={inputClass}
            onChange={(event) => setName(event.target.value)}
            placeholder="Group name (optional)"
            value={name}
          />
          <Button
            onClick={async () => {
              const conversation = await api.createGroup(picked, name);
              actions.openModal(null);
              await actions.select(conversation.id);
            }}
            variant="primary"
          >
            <Users size={14} /> Create
          </Button>
        </div>
      )}
    </Group>
  );
}

/** Picks a repo folder and opens its chief. Returns whether a project was opened. */
export async function addProject() {
  const result = await api.addProject();
  if (!result) {
    return false;
  }
  if ("error" in result) {
    await confirmDialog({
      title: "Couldn't add the project",
      message: result.error,
      cancellable: false,
    });
    return false;
  }
  actions.openModal(null);
  await actions.select(result.conversationId);
  return true;
}

export function NewChatModal() {
  const bots = useStore((state) => state.bots);
  const groupable = useGroupable().length >= 2;
  const [grouping, setGrouping] = useState(false);
  const taken = new Set(bots.map((bot) => bot.name));
  const templates = BOT_TEMPLATES.filter(
    (template) => !taken.has(template.name)
  );
  return (
    <Modal onClose={() => actions.openModal(null)} title="New chat" width={560}>
      <Group>
        <Row
          className="font-medium"
          onClick={() => actions.openModal({ kind: "create-bot" })}
        >
          <span className="bg-accent text-accent-fg flex size-7 items-center justify-center rounded-full">
            <Plus size={16} />
          </span>
          Create a bot
        </Row>
        <Row className="font-medium" onClick={() => void addProject()}>
          <span className="bg-surface-strong text-fg flex size-7 items-center justify-center rounded-full">
            <FolderGit2 size={15} />
          </span>
          <span className="flex-1">
            <span className="block">Add a project</span>
            <span className="text-fg-2 block text-[12px] font-normal">
              Pick a git repo. Its chief spawns task bots that work on their own
              branches until merged.
            </span>
          </span>
        </Row>
        <Row className="font-medium" onClick={() => void importBotFromFile()}>
          <span className="bg-surface-strong text-fg flex size-7 items-center justify-center rounded-full">
            <Import size={15} />
          </span>
          <span className="flex-1">
            <span className="block">Import a bot…</span>
            <span className="text-fg-2 block text-[12px] font-normal">
              Add a teammate someone shared as a .ngbbot file, or drop one on
              the window.
            </span>
          </span>
        </Row>
        {groupable && !grouping ? (
          <Row className="font-medium" onClick={() => setGrouping(true)}>
            <span className="bg-surface-strong text-fg flex size-7 items-center justify-center rounded-full">
              <Users size={15} />
            </span>
            <span className="flex-1">
              <span className="block">Start a group chat</span>
              <span className="text-fg-2 block text-[12px] font-normal">
                Bring 2 to 6 bots into one chat and @mention who should answer.
              </span>
            </span>
          </Row>
        ) : null}
      </Group>

      {groupable && grouping ? <GroupPicker /> : null}

      <TeammatePicker />

      {templates.length > 0 && (
        <section className="mt-5">
          <h3 className="text-fg-2 mb-1.5 px-3 text-[12px]">
            Hire a ready-made bot
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {templates.map((template) => (
              <button
                className="bg-surface hover:bg-surface-strong flex items-start gap-3 rounded-2xl p-3 text-left transition"
                key={template.name}
                onClick={() => void hireTemplate(template)}
                type="button"
              >
                <MarkGlyph
                  className="shrink-0"
                  mark={template.mark}
                  size={36}
                />
                <span className="min-w-0">
                  <span className="block text-[13.5px] font-medium">
                    {template.name}
                  </span>
                  <span className="text-fg-2 mt-0.5 line-clamp-2 block text-[12px]">
                    {template.blurb}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </Modal>
  );
}

export function CharacterPicker({
  mark,
  onChange,
}: {
  mark: Mark;
  onChange: (mark: Mark) => void;
}) {
  return (
    <div className="bg-surface rounded-2xl">
      <div className="flex flex-wrap justify-center gap-2.5 p-3.5">
        {(Object.keys(MARK_COLORS) as MarkColor[]).map((color) => (
          <button
            aria-label={color}
            className={cx(
              "size-6 rounded-full transition hover:scale-110",
              // Black would vanish on a dark sheet without the marks' outline.
              color === "black" && "mark-black",
              mark.color === color && "ring-2 ring-offset-2 ring-offset-surface"
            )}
            key={color}
            onClick={() => onChange({ ...mark, color })}
            style={{
              background: MARK_COLORS[color],
              ["--tw-ring-color" as string]: MARK_COLORS[color],
            }}
            type="button"
          />
        ))}
      </div>
      <div className="border-line flex justify-center gap-1 border-t px-3 py-2.5">
        {MARK_SHAPES.map((shape) => (
          <button
            aria-label={shape}
            className={cx(
              "rounded-full p-1 transition hover:bg-surface-strong",
              mark.shape === shape && "bg-raised ring-1 ring-line"
            )}
            key={shape}
            onClick={() => onChange({ ...mark, shape })}
            type="button"
          >
            <MarkGlyph mark={{ ...mark, shape }} size={24} />
          </button>
        ))}
      </div>
    </div>
  );
}

export function CreateBotModal() {
  const [mark, setMark] = useState<Mark>({ color: "green", shape: "triangle" });
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.suggestMark().then(setMark);
  }, []);

  const create = async () => {
    setBusy(true);
    const { conversation } = await api.createBot({
      name: name.trim(),
      role: role.trim(),
      instructions: instructions.trim(),
      mark,
    });
    actions.openModal(null);
    await actions.select(conversation.id);
  };

  return (
    <Modal
      footer={
        <div className="flex justify-end">
          <Button
            disabled={!name.trim() || busy}
            onClick={() => void create()}
            variant="primary"
          >
            Create bot
          </Button>
        </div>
      }
      onClose={() => actions.openModal(null)}
      title="New bot"
    >
      <div className="flex justify-center pb-4">
        <MarkGlyph mark={mark} size={84} />
      </div>
      <CharacterPicker mark={mark} onChange={setMark} />
      <Field label="Name">
        {(id) => (
          <input
            autoFocus
            className={inputClass}
            id={id}
            onChange={(event) => setName(event.target.value)}
            placeholder="Sous Chef"
            value={name}
          />
        )}
      </Field>
      <Field label="Job">
        {(id) => (
          <input
            className={inputClass}
            id={id}
            onChange={(event) => setRole(event.target.value)}
            placeholder="Meal prepping"
            value={role}
          />
        )}
      </Field>
      <Field
        hint="You can change this any time from the bot's details."
        label="Instructions"
      >
        {(id) => (
          <textarea
            className={textareaClass}
            id={id}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder="Help me prepare a meal prep and the groceries I need to buy every week."
            rows={4}
            value={instructions}
          />
        )}
      </Field>
    </Modal>
  );
}
