// What the menu bar item shows, as plain data: the glyph, the count beside
// it, and its menu. The Electron side (tray.ts) only draws it.

/** How many chats the menu lists; the rest are a click away in the app. */
export const MENU_CHATS = 8;
const SUBLABEL_LIMIT = 60;
const WHITESPACE = /\s+/gu;

export type TeamState = {
  /** Bots taking a turn right now. */
  working: number;
  paused: boolean;
  /** Chats waiting on the human, the most recently asked first. */
  waiting: { conversationId: string; title: string; text: string }[];
};

export type TrayGlyph = "idle" | "working" | "paused";

export type TrayAction =
  | { kind: "open"; conversationId?: string }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "quit" };

export type TrayItem =
  | { type: "separator" }
  /** A line that says how things stand, or names a section. */
  | { type: "status" | "header"; label: string }
  | { type: "action"; label: string; sublabel?: string; action: TrayAction };

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

const clip = (text: string) => {
  const line = text.replace(WHITESPACE, " ").trim();
  return line.length > SUBLABEL_LIMIT
    ? `${line.slice(0, SUBLABEL_LIMIT - 1).trimEnd()}…`
    : line;
};

/** "3 bots working · 1 chat needs you", for the menu's first line and the tooltip. */
export function teamSummary({ working, paused, waiting }: TeamState) {
  const parts: string[] = [];
  if (paused) {
    parts.push("Paused");
  }
  if (working > 0) {
    // Paused, a running turn only goes as far as its next step.
    parts.push(
      `${count(working, "bot", "bots")} ${paused ? "finishing up" : "working"}`
    );
  }
  if (waiting.length > 0) {
    parts.push(
      waiting.length === 1
        ? "1 chat needs you"
        : `${waiting.length} chats need you`
    );
  }
  return parts.join(" · ") || "All quiet";
}

/** The glyph: eyes closed while paused, glancing aside while bots work. */
export function trayGlyph({ working, paused }: TeamState): TrayGlyph {
  if (paused) {
    return "paused";
  }
  return working > 0 ? "working" : "idle";
}

/** Beside the glyph, like a badge: how many chats need the human, or nothing. */
export const trayTitle = ({ waiting }: TeamState) =>
  waiting.length > 0 ? String(waiting.length) : "";

export function trayMenu(state: TeamState): TrayItem[] {
  const listed = state.waiting.slice(0, MENU_CHATS);
  const more = state.waiting.length - listed.length;
  return [
    { type: "status", label: teamSummary(state) },
    { type: "action", label: "Open Not Grok Bot", action: { kind: "open" } },
    ...(listed.length > 0
      ? [
          { type: "separator" } as const,
          { type: "header", label: "Needs You" } as const,
          ...listed.map(
            (chat): TrayItem => ({
              type: "action",
              label: chat.title,
              sublabel: clip(chat.text),
              action: { kind: "open", conversationId: chat.conversationId },
            })
          ),
        ]
      : []),
    ...(more > 0
      ? [
          {
            type: "action",
            label: `${count(more, "More Chat", "More Chats")}…`,
            action: { kind: "open" },
          } as const,
        ]
      : []),
    { type: "separator" },
    state.paused
      ? {
          type: "action",
          label: "Resume All Bots",
          action: { kind: "resume" },
        }
      : { type: "action", label: "Pause All Bots", action: { kind: "pause" } },
    { type: "separator" },
    { type: "action", label: "Quit Not Grok Bot", action: { kind: "quit" } },
  ];
}
