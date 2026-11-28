import { CornerDownLeft } from "lucide-react";
import { Modal } from "@/components/ui";
import { actions } from "@/lib/store";

// ⌘/ (Help → Keyboard Shortcuts): every shortcut in one sheet, so nothing
// the keyboard can do has to be found by accident.

/** Return, drawn rather than typed: the bundled emoji font would paint "↩" as an emoji. */
const RETURN = "return";

type Shortcut = { keys: string[]; what: string };

const GROUPS: { title: string; shortcuts: Shortcut[] }[] = [
  {
    title: "Getting around",
    shortcuts: [
      { keys: ["⌘", "K"], what: "Go to any chat, project or setting" },
      { keys: ["⌘", "F"], what: "Search messages" },
      { keys: ["⌘", "1 – 9"], what: "Open a chat by its place in the list" },
      { keys: ["⌥", "⌘", "↑ ↓"], what: "Previous or next chat" },
      { keys: ["⌘", "I"], what: "Show or hide details" },
      { keys: ["⇧", "⌘", "C"], what: "Show or hide the bot's computer" },
      { keys: ["⌘", ","], what: "Settings" },
      { keys: ["⌘", "/"], what: "Keyboard shortcuts" },
    ],
  },
  {
    title: "Adding to the team",
    shortcuts: [
      { keys: ["⌘", "N"], what: "New chat: hire, create or import a bot" },
      { keys: ["⇧", "⌘", "O"], what: "Add a project (a git repo)" },
    ],
  },
  {
    title: "Writing",
    shortcuts: [
      { keys: [RETURN], what: "Send" },
      { keys: ["⇧", RETURN], what: "New line" },
      { keys: ["@"], what: "Mention a bot" },
      { keys: ["/"], what: "Use a skill" },
      { keys: ["↑ ↓", RETURN], what: "Pick a suggestion" },
      { keys: ["esc"], what: "Stop replying to a message" },
    ],
  },
  {
    title: "Lists and sheets",
    shortcuts: [
      { keys: ["↑ ↓"], what: "Move through results" },
      { keys: [RETURN], what: "Open" },
      { keys: ["esc"], what: "Close" },
    ],
  },
];

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex shrink-0 gap-1">
      {keys.map((key) => (
        <kbd
          className="bg-surface text-fg-2 inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 font-sans text-[12px]"
          key={key}
        >
          {key === RETURN ? (
            <CornerDownLeft aria-label="Return" size={13} />
          ) : (
            key
          )}
        </kbd>
      ))}
    </span>
  );
}

export function ShortcutsSheet() {
  return (
    <Modal
      onClose={() => actions.openModal(null)}
      title="Keyboard shortcuts"
      width={520}
    >
      {GROUPS.map((group) => (
        <section className="mt-5 first:mt-0" key={group.title}>
          <h3 className="text-fg-2 mb-1.5 px-1 text-[12px] font-medium">
            {group.title}
          </h3>
          {group.shortcuts.map((shortcut) => (
            <div
              className="border-line flex min-h-9 items-center gap-3 px-1 text-[13.5px] not-last:border-b"
              key={shortcut.what}
            >
              <span className="flex-1">{shortcut.what}</span>
              <Keys keys={shortcut.keys} />
            </div>
          ))}
        </section>
      ))}
    </Modal>
  );
}
