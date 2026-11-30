import { toolName } from "@/mods/definitions";
import type { ModEvents, UiReplaceable, UiSlots } from "@/shared/ngb";

// AGENTS.md, the guide Not Grok Bot writes to its home folder on every start:
// what can be changed, how, and how to check the result. Pure, so tests can
// hold it to the app's real styles and API.

/** Every event a mod can listen to, in the order the guide lists them. */
export const MOD_EVENTS = [
  "message",
  "task-ready",
  "turn-end",
] as const satisfies readonly (keyof ModEvents)[];

/** Where each slot is, for the guide. Keyed by the type, so a new slot can't go unexplained. */
const SLOT_PLACES: Record<keyof UiSlots, string> = {
  "sidebar.top": "above the chat list",
  "sidebar.bottom": "under the chat list, above the settings button",
  "chat.header":
    "the chat header's right side, before the computer and details buttons (`conversation`)",
  "chat.empty": "under the bot in a chat with no messages yet (`conversation`)",
  "composer.actions":
    "beside the composer, after the attach button (`conversation`)",
  "message.footer": "under each message (`message`, `conversation`)",
  "message.menu":
    "a message's right-click menu: a function returning `{ label, onClick, danger? }`, a list of them, or null (`message`, `conversation`)",
  "details.sections": "a section in a bot's details panel (`bot`)",
  "inspector.tabs": "a whole tab in a bot's computer, with `{ title }` (`bot`)",
  "settings.tabs": "a whole Settings tab, with `{ title }`",
  "app.overlay": "over everything; position it yourself",
};

/** The pieces ngb.replace takes, for the guide. */
const REPLACEABLE_PIECES: Record<keyof UiReplaceable, string> = {
  "sidebar.row": "a chat in the sidebar (`conversation`, `selected`)",
  "sidebar.pin":
    "a pinned chat at the top of the sidebar (`conversation`, `selected`)",
  "chat.header": "the bar above a chat (`conversation`)",
  "chat.empty": "a chat with no messages yet (`conversation`)",
  "message.bot": "a bot's message bubble (`message`)",
  composer: "the message box and its buttons (`conversation`)",
};

const list = (entries: Record<string, string>) =>
  Object.entries(entries)
    .map(([name, text]) => `- \`${name}\`: ${text}`)
    .join("\n");

export type CssVariable = { name: string; light: string; dark: string | null };

/** What each of the app's color tokens paints. A test keeps it in step with styles.css. */
export const CSS_VARIABLE_ROLES: Record<string, string> = {
  "--bg": "the window behind chats and panels",
  "--sidebar": "the chat list",
  "--surface": "cards, fields and grouped lists",
  "--surface-strong": "hovered and pressed surfaces",
  "--raised": "sheets, menus and dialogs",
  "--bubble": "bots' message bubbles",
  "--bubble-user": "your message bubbles",
  "--text": "text",
  "--text-2": "secondary text",
  "--text-3": "hints, captions and timestamps",
  "--line": "hairlines and borders",
  "--accent": "primary buttons",
  "--accent-text": "text on primary buttons",
  "--link": "links and focus rings",
  "--danger": "errors and destructive actions",
  "--success": "switches that are on, and additions in diffs",
  "--attention": "chats and asks waiting on you (approvals, questions)",
  "--shadow": "the shadow under sheets and menus",
  "--overlay": "the dim behind sheets",
  "--chat-scale":
    "chat text size; Settings → General → Text size sets it, so leave it alone",
};

const ROOT_BLOCK = /:root\s*\{(?<body>[^}]*)\}/u;
const DARK_ROOT_BLOCK =
  /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{(?<body>[^}]*)\}/u;
const DECLARATION = /(?<name>--[\w-]+)\s*:\s*(?<value>[^;]+);/gu;

const declarations = (body: string | undefined) =>
  new Map(
    [...(body ?? "").matchAll(DECLARATION)].map((match) => [
      match.groups?.name ?? "",
      (match.groups?.value ?? "").replace(/\s+/gu, " ").trim(),
    ])
  );

/** The custom properties on :root in the app's stylesheet, light and dark. */
export function cssVariables(css: string): CssVariable[] {
  const light = declarations(ROOT_BLOCK.exec(css)?.groups?.body);
  const dark = declarations(DARK_ROOT_BLOCK.exec(css)?.groups?.body);
  return [...light].map(([name, value]) => ({
    name,
    light: value,
    dark: dark.get(name) ?? null,
  }));
}

const EXAMPLE_TOOL = toolName("dice", "roll");

export function buildGuide(context: {
  version: string;
  /** The Node.js version mods run on. */
  node: string;
  home: string;
  cssVariables: CssVariable[];
}): string {
  const variables = context.cssVariables
    .map(
      ({ name, light, dark }) =>
        `| \`${name}\` | ${CSS_VARIABLE_ROLES[name] ?? ""} | \`${light}\` | ${dark ? `\`${dark}\`` : "same"} |`
    )
    .join("\n");
  return `# Not Grok Bot

<!-- Written by Not Grok Bot ${context.version} on every start. Edits here are overwritten. -->

If \`AGENTS.local.md\` is in this folder, read it too: the person's own notes
on their setup (what they changed and how they like it). Not Grok Bot never
writes or replaces it; put lasting notes about this machine's setup there.

This folder (\`${context.home}\`) is **Not Grok Bot's interface, as files**.
Not Grok Bot is a macOS app of AI teammates: bots people message like
coworkers, each with a computer (a browser screen, a terminal, a folder).
When someone asks for a change to the app itself ("make it warmer", "give
the bots a tool for our wiki", "a menu item that posts my standup", "a panel
of what's waiting to merge"), you make it here, by editing \`theme.css\` or
writing a mod. Saves apply while the app runs, within a second.

## What you can and can't do

You can: restyle the whole window with CSS; put your own components in named
places in the window (the sidebar, the chat header, beside the composer,
under messages, a message's menu, a bot's details and computer, Settings,
floating over everything); swap built-in pieces (a sidebar row, the chat
header, an empty chat, a bot's message bubble, the composer) for your own,
wrapping the original or not; give every bot new tools (with or without the
human's approval per call); add items to the app's **Mods** menu and
Markdown panels to each bot's computer; react when a message arrives, a bot
finishes a turn, or a task bot is ready to merge; post notes into chats,
message bots as the human, and show notifications.

A mod is one or two JavaScript files. \`main.js\` runs in the app's main
process with full access to the Mac (files, programs, the network).
\`ui.js\` runs in the window with the app's own React, its UI kit and
read-only app state; the two talk through \`ngb.call\` and \`ngb.handle\`.

You can't: reach the app's database or its state except through \`ngb\`,
add web views, or import npm packages in \`ui.js\` (only files in its own
folder). The built-in Settings tabs sit in the same slot as mods' tabs.

## The files

| File | What it decides | Applied |
|---|---|---|
| \`theme.css\` | the look: colors, fonts, spacing, on top of the app's styles | live |
| \`mods/<name>/mod.json\` | a mod's name and description | live |
| \`mods/<name>/main.js\` | what the mod does in the main process (and the files it imports) | live (reloads the mod) |
| \`mods/<name>/ui.js\` | what the mod adds to the window (and the files it imports) | live (reloads the mod) |
| \`mods/<name>/status.json\` | whether the mod loaded (both files), its error, what it added | written by the app |
| \`data/<name>/\` | a mod's own files (\`ngb.dataDir\`) | yours |
| \`ngb.d.ts\` | the mod API's types, for this version | rewritten on every start |
| \`AGENTS.md\` | this guide | rewritten on every start |
| \`AGENTS.local.md\` | the person's notes on their setup | never written by the app |

Don't edit \`AGENTS.md\` or \`ngb.d.ts\`: the app rewrites them.

## Changing things safely

- **If you're a bot in the app** (the Modder), what you write under \`mods/\`
  or to \`theme.css\` is a draft: you can read it back, but none of it runs or
  shows until the person approves that exact version. When a change is
  complete, call \`load_mod\` with the mod's folder name (or \`theme.css\`).
  It shows them what changed, waits for their OK, then loads it and tells
  you how it went. Until then their last approved version keeps running.
  Saves from outside the app (the person's editor, an agent in a terminal)
  apply at once, as below.
- A save applies at once. A broken mod keeps its last good version running,
  and \`mods/<name>/status.json\` says what went wrong. **Read it after every
  change**; it updates within a second of the save (compare \`loadedAt\`).
- Settings → Mods lists each mod with its status and error, and turns mods
  on and off. Mods → Reload Mods (the menu) loads them all again.
- **Escape hatch:** hold Option while opening Not Grok Bot, or start it with
  \`NGB_SAFE_MODE=1\`. Safe mode loads no mods (main.js or ui.js) and no \`theme.css\`, so a
  broken style or mod can always be fixed. Settings → Mods says when it's on.

## theme.css

Plain CSS, applied after the app's own styles, so the same selector wins.
The app is built from these color tokens; change them rather than chasing
class names, which can change between versions.

| Variable | Paints | Light | Dark |
|---|---|---|---|
${variables}

Light values are on \`:root\`. Dark mode (the system's, or Settings →
Appearance → Dark) uses the dark values, so a change that should hold in both
needs both blocks:

\`\`\`css
:root {
  --bg: #fbf7f0;
  --bubble-user: #d9622b;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #17130f;
    --bubble-user: #e07a45;
  }
}
\`\`\`

In dark mode, sheets and menus also raise \`--surface\` and \`--surface-strong\`
one step (\`[role="dialog"]\`, \`[role="menu"]\`), so override those there too.
Fonts: \`body { font-family: "Avenir Next", sans-serif; }\` changes the whole
app; \`code, pre { font-family: … }\` the monospace text. A rule the browser
can't read is skipped, like on any web page; the rest still applies.

## Mods: \`mods/<name>/\`

\`\`\`
mods/<name>/
  mod.json     { "name": "Dice", "description": "Gives bots a dice roller." }
  main.js      the main process: an ES module whose default export is setup(ngb)
  ui.js        the window: the same, with the window's ngb (see "The window")
  status.json  written by the app on every load
\`\`\`

- \`<name>\` is the folder: lowercase letters, digits, \`-\` and \`_\`. It names
  the mod's tools, so keep it short. \`mod.json\` takes only \`name\` (shown
  in Settings) and \`description\`.
- A mod needs \`main.js\`, \`ui.js\` or both. Each default-exports
  \`setup(ngb)\`, which may be async and may return a cleanup function (stop
  timers, close servers). In \`main.js\`, register tools, commands, panels,
  handlers and events while setup runs; later calls throw.
- Saving any file in the folder reloads the mod: its cleanup runs, then the
  new setup. Files it imports (\`./lib.js\`) reload with it. If the new
  version fails to import or its setup throws, the old version comes back.
- \`main.js\` runs in the app's main process on Node ${context.node}: \`node:\`
  built-ins and \`fetch\` work. It can only import files inside \`mods/\`, so
  packages need a \`node_modules\` in the mod's folder.
  Keep state in \`ngb.dataDir\`: writing files inside \`mods/\` reloads the mod.
- Every API is typed in \`ngb.d.ts\` (\`Ngb\` for \`main.js\`, \`NgbUi\` for
  \`ui.js\`). Start a file with the JSDoc line in the examples and editors
  check the mod against it.

### A mod

\`\`\`js
// mods/dice/main.js
/** @param {import("../../ngb").Ngb} ngb */
export default function setup(ngb) {
  // Every bot gets this tool, as ${EXAMPLE_TOOL}.
  ngb.tool({
    name: "roll",
    description: "Roll a die. Use it whenever someone wants a random number.",
    input: {
      type: "object",
      properties: { sides: { type: "integer", minimum: 2 } },
      required: ["sides"],
    },
    run: ({ sides }) => \`Rolled \${1 + Math.floor(Math.random() * sides)}\`,
  });

  // An item in the Mods menu. ctx has the chat on screen and its bot.
  ngb.command({
    id: "lucky",
    title: "Post a Lucky Number",
    run: ({ bot }) => {
      if (bot) {
        ngb.post({ bot: bot.id, text: \`Lucky number: \${Math.ceil(Math.random() * 100)}\` });
      }
    },
  });

  // A panel in the Mods tab of every bot's computer.
  ngb.panel({
    id: "waiting",
    title: "Waiting to merge",
    render: () => {
      const waiting = ngb.bots().filter((bot) => bot.task?.status === "review");
      const list = waiting.map((bot) => \`- **\${bot.name}** on \\\`\${bot.task.branch}\\\`\`).join("\\n");
      return \`\${list || "Nothing is waiting."}\\n\\n[Post a lucky number](mod:lucky)\`;
    },
  });

  ngb.on("task-ready", ({ bot, project }) =>
    ngb.notify({ title: \`\${bot.name} is ready to merge\`, body: project })
  );

  const timer = setInterval(() => {}, 60_000);
  return () => clearInterval(timer);
}
\`\`\`

### The \`ngb\` API

- \`ngb.tool({ name, description, input, approval, run(input, ctx) })\`: a tool
  every bot gets, named \`mod_<folder>__<name>\` so it can't clash with the
  app's tools. \`input\` is a JSON Schema whose top level is an object (leave
  it out for no input). \`approval: "ask"\` shows the human an Allow / Deny card
  in the chat before each call. \`run\` returns text or anything JSON can carry;
  throwing tells the bot the tool failed. \`ctx\` has \`bot\`, \`conversation\` and
  an abort \`signal\` (the human pressed Stop).
- \`ngb.command({ id, title, run(ctx) })\`: an item in the Mods menu. \`ctx\` has
  the chat on screen (\`conversation\`) and its \`bot\` (a group's first member).
- \`ngb.panel({ id, title, render(ctx) })\`: \`render\` returns Markdown, shown in
  the Mods tab of a bot's computer (\`ctx.bot\`). It renders when shown, on its
  refresh button, and after a link in it runs. \`[Label](mod:<command-id>)\` runs
  one of this mod's commands; other links open in the browser.
- \`ngb.on(event, handler)\`, events: ${MOD_EVENTS.map((event) => `\`${event}\``).join(", ")}.
  \`message\` is a finished chat message (\`from\` is null for the human),
  \`turn-end\` a bot's finished turn with everything it said (\`reply\`), and
  \`task-ready\` a task bot whose work is committed and waiting to be merged.
- \`ngb.bots()\`: the team as it is now.
- \`ngb.post({ bot, text, detail })\`: a one-line note in a bot's own chat (the
  detail shows when it's clicked). The bot reads it too. \`bot\` is a name or id.
- \`ngb.ask({ bot, text })\`: messages a bot in its own chat as the human; it
  answers like any message (listen for \`turn-end\` to read the answer).
- \`ngb.notify({ title, body })\`: a macOS notification.
- \`ngb.mod\` is the folder name and \`ngb.dataDir\` the mod's own folder.

- \`ngb.handle(name, handler(input, ctx))\`: answers \`ngb.call(name, input)\` from
  this mod's \`ui.js\`. Return anything structured clone can carry.
Don't answer \`message\` events with \`ngb.ask\` without a guard: the question
is a message too.

## The window: \`ui.js\`

\`ui.js\` default-exports \`setup(ngb)\`, here an \`NgbUi\` (see \`ngb.d.ts\`):

- \`ngb.h\` is React's \`createElement\` and \`ngb.React\` the app's own React
  (\`useState\`, \`useEffect\`, \`useMemo\`, \`useRef\`, \`useCallback\`). There's no
  JSX and no build step: write \`h("div", { className: "…" }, child)\`.
- \`ngb.ui\` is the app's UI kit, so mods look native: \`Button\`, \`IconButton\`,
  \`Group\` and \`Row\` (grouped lists), \`Field\`, \`Chip\`, \`Toggle\`, \`Segmented\`,
  \`MarkGlyph\` and \`BotAvatar\` (a bot's mark), \`Markdown\`, \`Icon\` (names in
  \`UiIconName\`), \`inputClass\`, \`textareaClass\` and \`cx\`.
- A mark (\`ModMark\`) is a \`color\`, a \`shape\` and \`eyes\`, by name; unset
  \`eyes\` are the slanted ones. Pass \`bot.mark\` as it is, or make one up
  (\`{ color: "navy", shape: "mochi", eyes: "wink" }\`); a name this version
  doesn't have is drawn as one it does.
- \`ngb.hooks\`: \`useBots\`, \`useConversations\`, \`useOpenChat\`, \`useMessages(id)\`,
  \`useSettings\`, \`useWorking\`. Read-only, and React hooks: call them while a
  component renders. A message (from \`useMessages\`, or a slot's \`message\`)
  has \`reactions\`: the emoji on it like tapbacks, one per person, oldest
  first (\`botId\` is null for the human).
- \`ngb.actions\`: \`openChat(id)\`, \`openSettings(tab)\`, \`openComputer(botId)\`,
  \`send(conversationId, text)\` (as the human), \`runCommand(id)\` (this mod's).
- \`ngb.call(name, input)\` runs this mod's \`main.js\` handler and resolves with
  what it returns (it rejects with the handler's error).
- \`ngb.slot(name, Component, { order })\` adds a component to a slot and
  returns a function that takes it out. Built-in Settings tabs are ordered 10
  to 70; mods default to 100.
- \`ngb.replace(name, Component)\` swaps a built-in piece. The component gets
  the piece's props and \`Original\`: render \`h(Original)\` to wrap the
  built-in as it was. The last mod to replace a piece wins.

Slots:

${list(SLOT_PLACES)}

Pieces \`ngb.replace\` takes:

${list(REPLACEABLE_PIECES)}

Styling: Tailwind classes work only where the app already uses them (it
builds just those); for anything else use \`style\` with the color tokens,
\`style: { background: "var(--surface)", color: "var(--text-2)" }\`, so light
and dark mode both hold.

Every component a mod adds renders inside its own error boundary: one that
throws shows a small error in its place (and a replaced piece falls back to
the original), its error goes to \`status.json\` as \`runtimeError\`, and the
rest of the app carries on. Uncaught errors from a mod's event handlers and
timers in the window are reported the same way.

### Three examples

\`\`\`js
// mods/team/ui.js
/** @param {import("../../ngb").NgbUi} ngb */
export default function setup(ngb) {
  const { h, ui, hooks } = ngb;

  // A widget under the chat list: who's working right now.
  ngb.slot("sidebar.bottom", function Working() {
    const bots = hooks.useBots();
    const working = new Set(Object.values(hooks.useWorking()).flat());
    const busy = bots.filter((bot) => working.has(bot.id));
    return h(
      "div",
      { className: "flex items-center gap-2 rounded-xl bg-surface px-3 py-2 text-[12.5px] text-fg-2" },
      h(ui.Icon, { name: "bot", size: 14 }),
      busy.length ? \`\${busy.map((bot) => bot.name).join(", ")} working\` : "Everyone's free"
    );
  });

  // An item in a bot message's right-click menu, handled by main.js
  // (there: ngb.handle("save", (text) => …)).
  ngb.slot("message.menu", ({ message }) =>
    message.kind === "bot"
      ? { label: "Save to Notes", onClick: () => void ngb.call("save", message.text) }
      : null
  );

  // Every bot bubble, wrapped: the original, then a word count under it.
  ngb.replace("message.bot", ({ message, Original }) =>
    h(
      "div",
      { className: "flex w-full flex-col items-start" },
      h(Original),
      h("span", { className: "text-fg-3 mt-1 ml-3 text-[11.5px]" }, \`\${message.text.split(" ").length} words\`)
    )
  );
}
\`\`\`

A wrapper around \`Original\` should take the full width (\`w-full\`) and keep
its children to the left (\`items-start\`), or the bubble narrows: it sizes
itself against its parent.

### Check before you finish

\`mods/<name>/status.json\`, rewritten on every load:

\`\`\`json
{
  "ok": true,
  "enabled": true,
  "tools": ["${EXAMPLE_TOOL}"],
  "commands": ["lucky"],
  "panels": ["waiting"],
  "handles": [],
  "ui": { "ok": true, "slots": ["sidebar.bottom"], "replaces": ["message.bot"] },
  "loadedAt": "2026-01-01T09:00:00.000Z"
}
\`\`\`

- \`ok: false\` comes with \`error\`, the reason and where (\`main.js:4:7\`, or
  \`ui.js: …\` for the window's file). The lists then show what's still running
  from the last good version.
- \`ui\` is there when the mod has a \`ui.js\`: its slots and replaced pieces.
  \`ui.ok\` is null until the window has loaded the latest save (it loads when
  the window is open).
- \`enabled: false\`: it's turned off in Settings → Mods, so nothing runs.
- \`runtimeError\`: the latest error a handler, command, panel or component
  threw since the mod loaded, with \`in\` (which one, e.g. \`slot sidebar.top\`)
  and \`at\`.

Never call a mod done until its status is \`ok\` and you've tried what it adds
(ask a bot to use the tool, pick the menu item, open the panel).

## Keep in mind

- Mods are trusted code with full access to the Mac. Settings → Mods says so.
  Only add mods the person asked for or trusts.
- One mod per idea. Don't change other mods unless the request needs it.
- Put lasting notes about what you changed in \`AGENTS.local.md\`.
`;
}
