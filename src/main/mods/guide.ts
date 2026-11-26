import { toolName } from "@/mods/definitions";
import type { ModEvents } from "@/shared/ngb";

// AGENTS.md, the guide Not Grok Bot writes to its home folder on every start:
// what can be changed, how, and how to check the result. Pure, so tests can
// hold it to the app's real styles and API.

/** Every event a mod can listen to, in the order the guide lists them. */
export const MOD_EVENTS = [
  "message",
  "task-ready",
  "turn-end",
] as const satisfies readonly (keyof ModEvents)[];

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

You can: restyle the whole window with CSS; give every bot new tools (with
or without the human's approval per call); add items to the app's **Mods**
menu; add Markdown panels to the **Mods** tab of each bot's computer; react
when a message arrives, a bot finishes a turn, or a task bot is ready to
merge; post notes into chats, message bots as the human, and show
notifications. Mods are JavaScript running in the app's main process with
full access to the Mac (files, programs, the network).

You can't: change the app's own screens beyond CSS, add web views or React
components, or reach the app's database. Mods see bots and chats through the
\`ngb\` API only.

## The files

| File | What it decides | Applied |
|---|---|---|
| \`theme.css\` | the look: colors, fonts, spacing, on top of the app's styles | live |
| \`mods/<name>/mod.json\` | a mod's name and description | live |
| \`mods/<name>/main.js\` | what the mod does (and any files it imports) | live (reloads the mod) |
| \`mods/<name>/status.json\` | whether the mod loaded, its error, what it added | written by the app |
| \`data/<name>/\` | a mod's own files (\`ngb.dataDir\`) | yours |
| \`ngb.d.ts\` | the mod API's types, for this version | rewritten on every start |
| \`AGENTS.md\` | this guide | rewritten on every start |
| \`AGENTS.local.md\` | the person's notes on their setup | never written by the app |

Don't edit \`AGENTS.md\` or \`ngb.d.ts\`: the app rewrites them.

## Changing things safely

- A save applies at once. A broken mod keeps its last good version running,
  and \`mods/<name>/status.json\` says what went wrong. **Read it after every
  change**; it updates within a second of the save (compare \`loadedAt\`).
- Settings → Mods lists each mod with its status and error, and turns mods
  on and off. Mods → Reload Mods (the menu) loads them all again.
- **Escape hatch:** hold Option while opening Not Grok Bot, or start it with
  \`NGB_SAFE_MODE=1\`. Safe mode loads no mods and no \`theme.css\`, so a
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
  main.js      an ES module whose default export is setup(ngb)
  status.json  written by the app on every load
\`\`\`

- \`<name>\` is the folder: lowercase letters, digits, \`-\` and \`_\`. It names
  the mod's tools, so keep it short. \`mod.json\` takes only \`name\` (shown
  in Settings) and \`description\`.
- \`main.js\` default-exports \`setup(ngb)\`. It may be async, and it may return
  a cleanup function (stop timers, close servers). Register tools, commands,
  panels and event handlers while setup runs; later calls throw.
- Saving any file in the folder reloads the mod: its cleanup runs, then the
  new setup. Files it imports (\`./lib.js\`) reload with it. If the new
  version fails to import or its setup throws, the old version comes back.
- Mods run in the app's main process on Node ${context.node}: \`node:\` built-ins
  and \`fetch\` work. Packages need a \`node_modules\` in the mod's folder.
  Keep state in \`ngb.dataDir\`: writing files inside \`mods/\` reloads the mod.
- Every API is typed in \`ngb.d.ts\`. Start \`main.js\` with the JSDoc line
  below and editors check the mod against it.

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

Don't answer \`message\` events with \`ngb.ask\` without a guard: the question
is a message too.

### Check before you finish

\`mods/<name>/status.json\`, rewritten on every load:

\`\`\`json
{
  "ok": true,
  "enabled": true,
  "tools": ["${EXAMPLE_TOOL}"],
  "commands": ["lucky"],
  "panels": ["waiting"],
  "loadedAt": "2026-01-01T09:00:00.000Z"
}
\`\`\`

- \`ok: false\` comes with \`error\`, the reason and where (\`main.js:4:7\`). The
  lists then show what's still running from the last good version.
- \`enabled: false\`: it's turned off in Settings → Mods, so nothing runs.
- \`runtimeError\`: the latest error a handler, command or panel threw since
  the mod loaded, with \`in\` (which one) and \`at\`.

Never call a mod done until its status is \`ok\` and you've tried what it adds
(ask a bot to use the tool, pick the menu item, open the panel).

## Keep in mind

- Mods are trusted code with full access to the Mac. Settings → Mods says so.
  Only add mods the person asked for or trusts.
- One mod per idea. Don't change other mods unless the request needs it.
- Put lasting notes about what you changed in \`AGENTS.local.md\`.
`;
}
