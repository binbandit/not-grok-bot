# Not Grok Bot

AI teammates that do real work, on your Claude, ChatGPT or GitHub Copilot plan or any AI gateway you already use.

Not Grok Bot is a macOS desktop app in the spirit of xAI's Grok Bot, but it isn't Grok Bot. You message bots like coworkers. Each one has a job, a computer of its own (a browser screen, a terminal and a folder), memory, and routines. Bots hand work to each other, and anything risky waits for your approval. It thinks with your Claude subscription (through Claude Code), your ChatGPT subscription (through Codex), your GitHub Copilot plan (through Copilot CLI), or whatever OpenAI-compatible endpoint you point it at.

## What it does

- **Bots you can text.** iMessage-style chats. Each bot has its own mark (a colored shape with eyes), a job and instructions you can edit. Seven ready-made bots ship with the app, or you can make your own. A new bot offers a few first things to say under its hello; a pick fills the composer, nothing is sent for you.
- **Keyboard first.** **⌘K** goes to any chat, bot, task bot, project or settings tab as you type, and runs the common actions (new chat, add a project, hire, pause, details, computer); with nothing typed it lists the chats that need you, then recent ones, so ⌘K Return goes back to the last chat. **⌘/** (Help → Keyboard Shortcuts) lists every shortcut: ⌘F searches messages (↑↓ and Return open a result on the message itself), ⌘I shows details, ⇧⌘C the bot's computer, ⌘1 to ⌘9 and ⌥⌘↑/↓ walk the sidebar.
- **What needs you shows.** A chat blocked on you (an approval, a question, a takeover) says what for in its sidebar row with an orange dot, instead of "Working…", and a folded project counts its task bots that need you. A chat error that says where to fix it ("Sign in from Settings → Models") has a **Fix it** button that opens that tab.
- **A computer per bot.** Every bot gets a Chromium screen it drives with snapshot refs, so any tool-calling model can use it. All screens share one browser profile, so a login done once works for every bot. Open the computer view to watch it live, take control for logins and CAPTCHAs, or **Teach a task**: do it once while recording, and the bot drafts a reusable skill from your demonstration.
- **Approvals.** Shell commands ask first (Allow once / Always allow / Deny). "Always allow" saves a narrow rule, such as `npm test` or `git commit`, for that project only. A rule never covers chained or expanded commands like `git status && rm -rf ~`, and interpreters (`python3 -c`, `node -e`, `sh`) always ask. Commands that only look run without asking: read-only git (`git status`, `log`, `diff`, `show`, `ls-remote origin`, `rev-list`…), reading GitHub (`gh pr list/view/diff/checks`, `gh run list/view`, `gh issue list/view`), `which`, and reading or listing the bot's own folder (`cat`, `head`, `ls`), plus listing where toolchains are installed. Reading anywhere else asks. A `gh` rule covers one action, so always allowing `gh pr review` never allows `gh pr merge`. Opening pull requests, merging and discarding work also need your OK.
- **Teamwork.** Bots message each other (`message_bot`), and group chats route by `@mention`. A bot can't bounce work back to someone who is waiting on it.
- **Memory, routines and skills.** Bots save facts they learn, run cron routines while the app is open, and load skills you cite with `/` in the composer. Two skills come built in for tools many developers use, shown only when the tool is installed: **Kite** (`kt`: quick saves landed as clean commits) and **Acre** (`acre`: a branch or pull request opened in a ready Git workspace). A skill you save with the same name takes their place. A routine run that finds nothing new stays quiet: the chat isn't marked unread, nobody is notified, and the run folds into one faint line ("Checked CI on main at 3:40 PM, nothing new") that the next quiet run replaces. Each routine keeps short notes for its next run, such as the last CI run it saw, so checks report only what's new; they're in the routine's details, where you can edit or clear them. A routine can **watch for news**: read-only commands (`gh pr list`, `gh run list`) that the app runs itself before each run, without the model, waking the bot only when what they print has changed. An unchanged check costs nothing and posts nothing, and one that fails (offline, `gh` signed out) says so on the routine and tries again next time. A **light** routine runs on the provider's light model at low effort: Haiku on Claude, the model Codex describes as its small one, a Copilot model that costs no premium requests, or the gateway's **Light model** in Settings → Models.
- **Always on.** Bots keep working with the window closed. A menu bar item shows how many bots are working and how many chats need you (approvals and questions), opens those chats, and pauses the team. While a bot works or a routine is a few minutes from running, the Mac stays awake (the display can still sleep). **Settings → General → Open at login** opens the app in the menu bar when you log in, so routines and watchers keep going after a restart.
- **Pause all.** **Pause All Bots** (in the menu bar item or the app menu) stops anything new from starting: messages, routines and hand-offs wait their turn. Running turns stop at their next step, without running it. **Resume** picks everything up where it stopped, and a routine that came due several times while paused runs once. The sidebar says when the team is paused, and a pause outlasts a restart.
- **Connectors.** Add MCP servers (remote URL or local command) and switch them on per bot.
- **Your data.** Export any chat as Markdown (right-click it in the sidebar, or **Export chat…** in its details). **Settings → Data** opens the data folder and the logs, and can delete everything: it stops every bot, discards task bots' worktrees and branches, and starts the app over on onboarding (the Computer folder's files stay unless you tick the box).

### Mods: change the app by editing files

The home folder (`~/.config/not-grok-bot`, or `NGB_HOME`) is the app's interface as files, and saves apply while it runs. Each start writes `AGENTS.md` there (what's possible, the color tokens, examples) and `ngb.d.ts` (the mod API's types for this version); your own notes go in `AGENTS.local.md`, which the app never touches.

- **`theme.css`** restyles the app on top of its own styles.
- **`mods/<name>/main.js`** runs in the main process: tools every bot gets (optionally approved per call), **Mods** menu commands, Markdown panels in a bot's computer, and events (a new message, a finished turn, a task bot ready to merge).
- **`mods/<name>/ui.js`** runs in the window with the app's React and UI kit: components in named slots (the sidebar, chat header, composer, message menus, details, Settings and more), and replacements for built-in pieces such as the bot bubble or the composer, wrapping the original or not.
- A broken save keeps the last good version running, and `mods/<name>/status.json` says what failed and where. A mod component that throws shows a small error in its place instead of breaking the app.
- **Settings → Mods** lists mods with their status and turns them on and off. Hold Option while opening the app (or set `NGB_SAFE_MODE=1`) to start without any mods or `theme.css`.
- Mods run with full access to your Mac, so only add ones you trust. The **Modder** bot works in the home folder: ask it for a change and it writes the mod and checks its status.
- **A bot's changes wait for your OK.** What the Modder writes under `mods/` or to `theme.css` is a draft, wherever the request came from (you, another bot, `ngb` or an agent over MCP). Nothing of it runs or shows until you approve that exact version on a card in its chat: the mod's name, each file's diff, and **Show files** to read the draft in the Finder. Until then the version you last approved keeps running; **Deny** drops the draft. Other bots can't write mods or `theme.css` at all, and a mod's `main.js` can only import files inside `mods/`. Your own edits (in your editor, or an agent in a terminal) still apply as you save.

### Bot packs: share teammates as files

Share a bot the way you share dotfiles. **Share bot…** in its details saves a `.ngbbot` file: who it is (name, job, mark, instructions), the model it thinks with, its routines, the connectors it uses, and the skills and mods it relies on (the ones it cites are ticked; add or drop others). What it remembers stays out unless you tick **Include what it remembers**.

- **No secrets travel.** Connector keys, tokens, URL passwords and secret-looking environment values become placeholders like `{{secret:GITHUB_TOKEN}}`, and well-known token shapes are cut out of instructions, skills and mod code. The gateway key never goes. After saving, the app lists what it left out.
- **Import** with **New chat → Import a bot…**, or drop a `.ngbbot` on the window. A preview shows who the bot is and what it brings, and asks for the secrets its connectors need (leave one blank to fill it in later in Settings → Connectors). A name already on your team gets a number (Deal Scout 2); a skill, connector or mod you already have the same of is shared instead of copied, and a connector to the same server uses your own secrets. Keeping its model is on only when this Mac can think with it, and a bot that wants the home folder only gets it if you say so.
- **Mods arrive switched off.** A pack is someone else's code, and mods run with full access to your Mac. After the import, open each mod's folder, read it, and turn it on there or in Settings → Mods.
- The new teammate introduces itself like any hire.
- **A repo's team.** A chief's details offer **Share team…** instead: the chief and its teammates (not task bots) in one pack, with the repo's name written as `{repo}`. Importing it asks which git repo it joins and fills that repo's name in. A new project's chief takes on the pack's chief and studies the repo; a repo you already lead keeps its chief, and the teammates join it.

The file is pretty-printed JSON so it diffs and reviews well. Version 1:

```jsonc
{
  "format": "not-grok-bot.pack",
  "version": 1,
  "exportedAt": "2026-11-26T09:41:00.000Z",
  "app": "0.1.0",
  "bots": [
    {
      "name": "Deal Scout",
      "role": "Tracks prices",
      "instructions": "…",
      "mark": { "color": "amber", "shape": "hexagon" },
      "model": { "provider": "claude", "model": "opus", "effort": "high" }, // optional
      "routines": [
        {
          "name": "Check prices",
          "cron": "0 9 * * 1",
          "instructions": "…",
          "enabled": true
        }
      ],
      "connectors": ["GitHub"], // names of connectors in this pack
      "memories": ["…"] // only with "Include what it remembers"
    }
  ],
  "skills": [{ "name": "Compare sellers", "description": "…", "body": "…" }],
  "connectors": [
    {
      "name": "GitHub",
      "description": "",
      "kind": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_TOKEN": "{{secret:GITHUB_TOKEN}}" },
      "secrets": [{ "id": "GITHUB_TOKEN", "label": "GITHUB_TOKEN" }]
    }
  ],
  "mods": [
    {
      "folder": "dice",
      "name": "Dice",
      "description": "…",
      "files": [
        { "path": "main.js", "text": "…" },
        { "path": "assets/icon.png", "base64": "…" }
      ]
    }
  ]
}
```

A team pack also has `"team": { "repo": "anvil", "lead": "{repo} Chief" }`: the repo it was shared from, and which bot is its chief. An http connector has `url` and `headers` instead of `command`, `args` and `env`. Every `{{secret:<id>}}` must be listed in its connector's `secrets`. Mod files are plain relative paths (no hidden files, `node_modules` or `status.json`), at most 2 MB each. The app checks all of this on import and says what's wrong, and refuses a newer `version` than it knows.

### Projects: a chief per repo, with temporary task bots

Add a git repo from **New chat → Add a project** (or "Or start with a git repo" during onboarding). Each project gets a **Chief** that works in the repo's main checkout. It's built for leading repo work at scale by chat: you set direction and policy, the chief and its task bots do the rest, and you hear about it in batches.

- **The chief studies the repo first.** When a project is added, the chief reads its README, `AGENTS.md` or `CLAUDE.md` and build files, and saves **repo notes** (how to build, test, lint, the conventions). Every task bot reads them, and the chief keeps them current as it learns. The app also finds the repo's own test, lint, typecheck and build commands (package scripts, Make, Cargo, Go, Swift, Python).
- **Work in, a task bot per task.** Ask for one change, paste a list, or hand over `gh issue list` output ("work through these 30 issues"), and the chief takes it all on. Each task bot gets its own branch (`ngb/<task>`) and git worktree, makes the change, runs the checks, commits (and opens a pull request with `gh` when there's a remote), and reports to the chief, not to you.
- **A few at a time, the rest queued.** A project runs 4 task bots at once by default (**Task bots at once** in the chief's details). The rest wait in a queue and start as others finish; work sent back for fixes while every slot is taken waits too, ahead of new tasks, so the limit holds. A queued task stays queued until its bot is really there, through a crash or a git failure (it says **Couldn't start** with the reason and is tried again a couple of minutes later). In the sidebar a project with many task bots folds into one line, like "12 working · 3 ready · 2 queued", that opens on a click.
- **Review with a risk, merge by policy.** The chief reviews each finished task (`review_task_bot`), then approves it with a risk (low, medium or high) and a reason, or sends it back with what to fix. An approval covers exactly the commit the chief read: a later push needs a new review before anything merges, and a task that reported blocked stays blocked until it's sent back to work or reports done. **Merging** in the chief's details decides what happens next: _I merge each one_, _When the chief approves and checks pass_, or _When the chief approves_, optionally for low-risk work only. High-risk work always waits for you. With a remote, merges go through `gh` the way the repo merges (squash, merge or rebase), only while the pull request's head is still the approved commit; "checks" are that commit's CI. Without one, the app merges the approved commit locally into a clean checkout of the base branch, and "checks" are the repo's own typecheck, lint and tests, run on a separate checkout of that commit (with the task's installed dependencies copied in). Right before every merge the app decides again under the policy as it is now, so tightening **Merging** stops auto-merges already waiting on checks. Every merge the app makes is noted in the chief's chat.
- **Digests, not pings.** Task bots and the chief talk among themselves without notifying you. When a batch settles, the chief sends one digest (shipped, ready for you, blocked, with links), plus a standup each morning (**Daily standup**). Only exceptions interrupt: a decision only you can make, a task blocked on you, or a high-risk change.
- **Change it by telling the chief.** "Merge low-risk stuff yourself once CI is green" or "run 8 at once" works too. Anything that lets the team do more without you asks for your OK first.
- **The task card keeps to what a lead needs:** where the task stands, its risk, and one action (**Merge into main**, or open its pull request). For anything else (a closer look, changes, dropping it), ask the chief. Open a task bot's computer and pick **Changes** to read its commits and full diff yourself.
- **When the work is merged, the task bot retires.** For GitHub repos the app watches the pull request. Either way the worktree, branch and chat go away, and a note stays in the chief's chat. A task bot with commits that weren't part of the merge (made after its pull request, say) stays instead, blocked, and the chief decides what happens to them.
- **Teammates for the repo.** New chat → **Teammates for <repo>** adds a CI Watcher, PR Reviewer, Issue Triager or Dependency Gardener to a project, with its routines already set up. They sit under the repo in the sidebar, work in its main checkout, speak up only when something is new, and hand changes to the chief, who turns them into tasks. CI Watcher, PR Reviewer and Issue Triager watch for news, so they think only when a run, a pull request or an issue changed, and CI Watcher and Issue Triager check on the light model. The GitHub ones need a remote and `gh`: reading pull requests, checks, runs and issues runs without asking, and writing to GitHub (a review comment, a label) asks first. Removing the project removes them too.
- **Commands** ask first by default. **Allow routine dev commands** (in the chief's details) lets the repo's own test, build, lint and typecheck scripts, the toolchains' checks and version questions (`node --version`, `mise ls`), and everyday git and gh run without asking: nothing that rewrites history, deletes, merges or closes on GitHub, or reads a local file to publish it (`--body-file`), and never `gh auth`. The only push that runs is the task's own branch to origin, named outright (`git push origin ngb/fix-login`). Scripts run only while the build setup reads as on the base branch: every script with its pre and post hooks, Makefiles and justfiles, `.npmrc`, `bunfig.toml`, toolchain pins and git hooks. A task that changed any of it asks again, and its local merge checks wait for you. That keeps what `npm test` means yours; the tests themselves are the task's code and run on your Mac. **Allow all** (or "Allow all commands in <repo>" on any approval) runs everything. Commands still run on your Mac.
- Each bot can think with its own provider and model (Details → Thinks with), for example Opus for a chief and a faster model for its task bots. Task bots inherit their chief's.

### From your terminal, scripts, CI and other agents

**Settings → Developer → Install** links the `ngb` command into a folder on your PATH (`~/.local/bin` when it's there). It reaches the running app through a socket in the data folder that only your user can open, so it works while Not Grok Bot is open.

```sh
ngb bots                                           # the team, with each chief's task bots
ngb ask QA "is main green?"                        # waits, then prints the reply
npm test 2>&1 | ngb ask QA "why does this fail?"   # piped output goes under the question
gh issue list --label ready | ngb tell "web Chief" # hands over a batch without waiting
ngb chat QA                                        # recent messages
ngb status                                         # who's working, and what's waiting on you
```

- Bots match by name in any case, and a project's name reaches its chief. `--json` prints JSON for scripts. `ask --timeout 10m` stops waiting (the bot keeps working, and `ngb` exits 124 like `timeout`). `--from <name>` or `NGB_FROM` says where a message came from; in GitHub Actions it says so by itself.
- Everything sent this way shows in the bot's chat like your own message, with a note such as "from the terminal". Approvals still wait for you in the app, and `ngb ask` tells you when the bot is waiting on one.
- Each `ask` gets a turn of its own, so callers asking at once each get the answer to their own question. While someone waits on that answer, it doesn't mark the chat unread or notify you; the bot's other replies there still do.
- `ngb mcp` serves the team to Claude Code, Codex and other agents over MCP, with `list_bots`, `ask_bot`, `tell_bot` and `read_chat`. Settings → Developer has the setup lines for Claude Code and Codex. Their messages say which agent sent them.

## Where bots think

Settings → Models picks the team's default; any bot can override it. Claude, ChatGPT and Copilot models also take an **effort** (Low to Max, only the levels the model offers), for the team and per bot. On first run, onboarding looks for Claude Code, Codex and Copilot CLI on this Mac, starts on the best one it finds (a signed-in plan first: Claude, then ChatGPT, then Copilot) and says what it found. The AI gateway is one click away.

- **When a plan runs out, the team keeps working.** **When a plan runs out** (Settings → Models) orders the plans that take over. If one hits its limit, is busy or is signed out, the next takes the same turn on the model picked for it, and the chat gets one quiet line, like "Claude's plan limit is reached until 4:30 PM, so ChatGPT took this turn". The plan that refused is skipped until it resets (a few minutes when it didn't say, and tried again at least every half hour), so later turns go straight to the next one. A bot with a model of its own falls back only when its provider is in the order. Onboarding puts the other plans it finds signed in there. With no plan to take over, the chat says why and when the plan resets.
- **Usage.** The same page shows what each plan did today (turns, tokens and Copilot's premium requests) and when its limits reset, plus today's usage by project and the busiest bots. It's counted on this Mac and never sent anywhere.

- **Claude.** Uses Claude Code on this Mac, connected the way your own `claude` is: the Claude plan it's signed in with (no API key, the way t3code does it), or the gateway, Bedrock, Vertex or key you set it up with. That connection comes from the `env` block and credential helpers (`apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh`, `proxyAuthHelper`) in `~/.claude/settings.json`, and from what your login shell exports: base URLs, keys and tokens, custom headers, model aliases, Bedrock, Vertex and Foundry with their AWS and Google settings, gateway model discovery, proxies and certificates. It's read again for every turn, so an edit applies without a restart, and managed settings apply as Claude Code applies them. With model discovery on, the model list shows what the gateway offers. Settings → Models says where Claude Code reaches Claude (`Signed in · llm.corp.example`); a key the gateway turns away is fixed in those settings, not by signing in. **Sign in** opens Terminal on `claude auth login`, and the app checks again when you come back. What a terminal the app was opened from exports (`ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CONFIG_DIR`) is ignored. The rest of your Claude Code setup stays out: hooks, MCP servers, plugins, permissions, `CLAUDE.md`, the status line, and the model and effort you picked for your own sessions. Claude Code runs the loop through the Agent SDK, with its built-in tools off and the bot's own tools reaching it through an in-process MCP server, so bots act only through the app's tools, with the app's approvals and workspace limits. The connection's keys never go on a command line, in the log or to another plan, and one a gateway quotes back is masked.
- **ChatGPT.** Uses Codex on this Mac with your ChatGPT plan. Codex gets its own home inside the app's data (its shell, plugins, web search, skills and the context and tools bots don't use off, and none of your `~/.codex` config, MCP servers, `~/.agents/skills` or `AGENTS.md`), so you sign in once with **Sign in with ChatGPT** (**Sign out** lets another account sign in). Like Claude Code, it gets only what it needs from the app's environment, so an `OPENAI_BASE_URL` or API key exported in a terminal is ignored. The bot's tools are handed to Codex as dynamic tools over `codex app-server`.
- **GitHub Copilot.** Uses GitHub Copilot CLI on this Mac (`brew install copilot-cli`) with your Copilot plan, driven through GitHub's Copilot SDK. Copilot gets its own home inside the app's data and runs in the SDK's "empty" mode: its built-in tools, sub-agents, skills, memory and GitHub MCP server are off, and none of your `~/.copilot` settings, MCP servers, instructions or `AGENTS.md` reach a bot, so bots act only through the app's tools. It uses the GitHub CLI's account when `gh` is signed in; otherwise **Sign in** opens Terminal on `copilot login` for the app's Copilot. Tokens in the environment (`GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`) are ignored. Models show their premium request multiplier, and when premium requests run out the chat says when they reset.
- **AI gateway.** A base URL, a key and a model:

| Gateway               | Base URL                                                          |
| --------------------- | ----------------------------------------------------------------- |
| OpenAI                | `https://api.openai.com/v1`                                       |
| OpenRouter            | `https://openrouter.ai/api/v1`                                    |
| Portkey               | `https://api.portkey.ai/v1`                                       |
| Vercel AI Gateway     | `https://ai-gateway.vercel.sh/v1`                                 |
| Cloudflare AI Gateway | `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/compat` |
| LiteLLM               | `http://localhost:4000/v1`                                        |
| Ollama                | `http://localhost:11434/v1`                                       |
| LM Studio             | `http://localhost:1234/v1`                                        |

Portkey takes your Portkey API key (sent as `x-portkey-api-key`) and a Model Catalog model such as `@openai-prod/gpt-5.4-mini`. Anything else that speaks the Chat Completions API works with **Custom**. The model needs tool calling. "Model can see images" lets bots look at screenshots of their screen. The key is encrypted with the macOS keychain (Electron `safeStorage`).

## Running it

You need macOS, [Bun](https://bun.sh) and [just](https://just.systems) (`brew install just`).

```sh
just setup     # install dependencies
just install   # build the app and put it in ~/Applications
just dev       # or run it from source, reloading as you edit
```

`just install` quits a running copy first, as ⌘Q would, and replaces it; your bots and chats stay in `~/Library/Application Support/Not Grok Bot`. The app is signed when a Developer ID is in your keychain; a build made on your own Mac opens without one. `just dist` builds a `.dmg` to share, and `just uninstall` takes the app out of `~/Applications`.

Projects need `git`. Pull requests need the GitHub CLI (`gh auth login`). The app picks up your login shell's `PATH`, so Homebrew tools work when it's opened from Finder.

## Development

`just` lists every command.

```sh
just check         # Ultracite (Biome) lint + format; just fix fixes what it can
just typecheck     # main/preload, renderer and the ngb command
just test          # unit tests (bun test); pass paths to run some
just e2e           # builds, then drives the real app against a scripted mock gateway
just gate          # all of the above: what must pass before a commit
just bench         # the UI on a big seeded team
just bench-tokens  # every model call of six everyday scenarios, through the real engines
```

End-to-end runs keep their windows see-through and click-through, so you can keep working while they run.

`just bench-tokens` runs a 10-message chat, a task bot's change, a chief's batch of four, a day of watched routines, a group chat and a bot browsing through the real `claude` and `codex` CLIs (against local mock APIs, with throwaway homes and fake keys), the AI SDK and the fake Copilot, and writes `bench-results/token-burn.md`: calls, input tokens cached and not, output and premium requests, and where every token went. `BURN_ENGINES`, `BURN_SCENARIOS` and `BURN_CLAUDE=real` (through this Mac's own Claude Code endpoint, at real cost) narrow or widen it. The gate's `e2e/token-budget.spec.ts` runs the same scenarios on the mock gateway and the fakes, and fails when one takes more model calls or tokens than its budget.

### How it's put together

- `src/main`: the Electron main process, which is the source of truth.
  - `agent/`: the run loop, history building, instructions, approvals, and the project tools for chiefs (`chief-tools.ts`) and task bots.
  - `agent/engines/`: where a turn runs: the gateway (AI SDK `streamText`), Claude (Agent SDK), Codex (`codex app-server`) or Copilot (Copilot SDK). `bridge.ts` hands the same tools to all of them. `failures.ts` says which failures another plan could take over, `fallback.ts` decides the order and how long a plan sits out, and `agent/provider-turns.ts` hands a turn on and counts usage (`plans.ts`).
  - Prompts are built to be cached. The system prompt only changes with the bot (its instructions, memories, skills, routines, connectors, repo notes); the time and a chief's task bots go in a note at the end of each turn's latest message. `agent/threads.ts` keeps each turn's prompt an extension of the last one's: the chat is read in chunks (40 to 80 items, the oldest 40 dropped at once) and earlier turns' notes stay where they were. Claude gets the chat as one text block per line with a cache mark on the last, so the next turn reads the whole chat back (Claude Code's own last mark sits on an environment block after the chat, which never repeats); Codex and Copilot keep a thread per chat and get only what's new, starting over when the chat no longer lines up (an item removed or changed, another plan or model took the last turn, the thread grew past its use).
  - `computer/`: offscreen Chromium screens, the in-page snapshot script, the terminal, and workspaces.
  - `projects.ts` and `git.ts`: repos, worktrees, the task queue, merge detection, retiring and digests. `auto-merge.ts` merges approved work under a project's policy; `backlog.ts`, `digest.ts` and `repo-knowledge.ts` are the pure parts (backlog parsing, digest text, a repo's commands). The policies themselves are in `shared/policy.ts` and `shared/dev-commands.ts`.
  - `always-on/`: keeping the Mac awake, opening at login and the menu bar item; `awake.ts`, `needs-you.ts` and `tray-menu.ts` are the pure parts. Pausing lives in the runner, with its bookkeeping in `agent/pause.ts`. The menu bar glyphs are `resources/tray/*.svg`, rendered to template PNGs by `bun scripts/tray-icons.ts`.
  - `store.ts`: everything persists in one SQLite file (`node:sqlite`), as JSON documents plus a chat items table.
  - `local-api/`: the socket `ngb` talks to, and installing the command.
- `src/cli`: the `ngb` command and its MCP server. `bun run build:cli` bundles it into `out/cli` (one file, next to a launcher), which ships in the app's `Resources/cli` and runs on the app's own Electron as Node.
- `src/preload`: a two-function bridge (`invoke`, `on`).
- `src/renderer`: React, Tailwind and Zustand. The UI talks to main through the typed `Api` contract in `src/shared/api.ts`.

Data lives in `~/Library/Application Support/Not Grok Bot` (set `NGB_DATA_DIR` to use another folder). The shared computer folder is `Computer/` inside it, and task worktrees are in `Worktrees/`. The main process logs to `logs/main.log` (errors, failed turns and Codex's stderr, never message text or keys), rotating to `main.log.1` at about 5 MB. A provider's error is logged as its status and code, not its words, since a response can quote the request. Credentials in a command a bot asked to run are masked once the approval is answered, and in bots' history, exports and `ngb chat` even while it waits.
