<p align="center">
  <img
    src="resources/icon.png"
    width="128"
    height="128"
    alt="The Not Grok Bot icon: three teammates, an orange drop, a purple circle and a teal circle, each with two eyes"
  >
</p>

<h1 align="center">Not Grok Bot</h1>

<p align="center">
  <b>Lead a team of AI engineers by text.</b><br>
  Tell a repo's chief what you want. It runs task bots on their own branches,<br>
  merges what your policy allows and sends you one digest. You read it over
  coffee.
</p>

<p align="center">
  <a href="https://binbandit.github.io/not-grok-bot/">Docs</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="LICENSE">MIT license</a>
</p>

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset=".github/assets/hero-dark.png"
  >
  <img
    src=".github/assets/hero-light.png"
    alt="Not Grok Bot on a Wednesday morning. The storefront chief's standup says one task shipped, one is ready for Sam, one is blocked on a question and two are in flight. The sidebar shows pinned teammates, two repos with their task bots folded into counts, and a group chat."
  >
</picture>

A macOS app of AI teammates you message like coworkers, on your Claude, ChatGPT or GitHub Copilot plan, or any AI gateway. It's in the spirit of xAI's Grok Bot, but it isn't Grok Bot.

## Why it's different

- **A team, not another agent harness.** Bots have a name, a look of their own, a job, memory and routines that outlast any one chat. You never juggle sessions, terminals or worktrees. A repo's chief owns all of that.
- **Scale by delegation, not more screens.** Ask for one change or paste 30 issues. The chief runs task bots side by side (4 at a time by default, up to 12), reviews each one with a risk and a reason, and merges what your policy allows. You get a digest when a batch settles and a standup each morning. Only the calls that need you interrupt you.
- **Any model, on plans you already pay for.** Claude through Claude Code, ChatGPT through Codex, GitHub Copilot through Copilot CLI, or any OpenAI-compatible gateway, from OpenRouter to Ollama. When one plan hits its limit, the next one takes the turn.
- **Safe by default.** Commands ask first, and "Always allow" saves a narrow rule for that repo. Let a repo's tests, builds and everyday git run on their own, and the rest still waits for you. High-risk work always does. Commands that print the environment always ask, and secret-looking values in what a command prints are masked before the model, the chat or the logs see them.
- **Hackable.** Mods are files in a folder: a theme, tools for every bot, menu commands, panels and React components anywhere in the UI. Or ask the Modder bot and approve its draft. Skills you installed for other agents on this Mac show up too, off until you turn them on. Share a bot as a file, and reach the team from your terminal, scripts, CI and other agents.
- **Your data stays on your Mac.** Chats, memory and usage live in one SQLite file on your Mac. There's no account and no server of ours in between: bots talk straight to the models and tools you connect.
- **Frugal with tokens.** Prompts are built to stay cached from turn to turn. Routines can watch for news with plain commands and only wake a model when something changed, and quick checks run on a light model. Six everyday scenarios each have a token budget the tests hold them to.

## What it looks like at work

**Hand over the week.** Sam pastes a list and asks for two at a time. The chief asks before it merges on its own, starts a task bot per task and keeps notes on the repo for all of them.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset=".github/assets/project-dark.png"
  >
  <img
    src=".github/assets/project-light.png"
    alt="The storefront chief's chat: Sam's list of six tasks, the chief asking to merge low-risk work on its own and run two task bots at a time, which Sam allowed, then six task bots spawned. Its details show how the project runs, each task bot's stage and the repo notes."
  >
</picture>

**Routine work runs, risky work waits.** checkout-retries ran its tests and checked git on its own. The database migration waits for Sam's OK.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset=".github/assets/approval-dark.png"
  >
  <img
    src=".github/assets/approval-light.png"
    alt="A task bot asks to run bun run db:migrate, with Allow once, Always allow bun run and Deny. Its computer's terminal beside it shows bun test passing and git status, both run without asking."
  >
</picture>

**⌘K to anywhere.** What needs you comes first, then whatever you were in last.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset=".github/assets/switcher-dark.png"
  >
  <img
    src=".github/assets/switcher-light.png"
    alt="The quick switcher over a chat: checkout-retries needs approval at the top, then recent chats, teammates and task bots."
  >
</picture>

## Quick start

You need macOS, [Bun](https://bun.sh) and [just](https://just.systems) (`brew install just`).

```sh
git clone https://github.com/binbandit/not-grok-bot.git
cd not-grok-bot
just setup     # install dependencies
just install   # build the app and put it in ~/Applications
just dev       # or run it from source, reloading as you edit
```

On first run, onboarding looks for Claude Code, Codex and Copilot CLI on your Mac and starts on one that's signed in. An AI gateway is one click away. Projects need `git`, and pull requests need the GitHub CLI (`gh auth login`). Bots run commands with your login shell's environment, set up the way a new terminal tab is, so they find the same tools and settings you do.

## Docs

Everything else lives on the docs site, [binbandit.github.io/not-grok-bot](https://binbandit.github.io/not-grok-bot/).

- [Install and first run](https://binbandit.github.io/not-grok-bot/docs/start/install)
- [Models and plans](https://binbandit.github.io/not-grok-bot/docs/models): Claude, ChatGPT, Copilot, gateways, and what happens when a plan runs out
- [Projects](https://binbandit.github.io/not-grok-bot/docs/projects): chiefs, task bots, merging, digests and repo teammates
- [Approvals](https://binbandit.github.io/not-grok-bot/docs/approvals): what asks first, and the rules you save
- [Routines](https://binbandit.github.io/not-grok-bot/docs/routines): scheduled jobs that stay quiet when nothing changed
- [Mods](https://binbandit.github.io/not-grok-bot/docs/mods): themes, tools, panels and UI
- [Bot packs](https://binbandit.github.io/not-grok-bot/docs/packs): share teammates as files
- [`ngb`](https://binbandit.github.io/not-grok-bot/docs/cli) and [MCP](https://binbandit.github.io/not-grok-bot/docs/mcp): the team from your terminal, scripts, CI and other agents
- [Work on the app](https://binbandit.github.io/not-grok-bot/docs/develop): how it's built, tests and benches

## Develop

`just` lists every command. `just gate` runs lint, types, unit tests and the end-to-end tests, and must pass before a commit. The end-to-end tests drive the real app against a scripted gateway, with windows you can't see, so you can keep working while they run. `just screenshots` rebuilds the screenshots above the same way.

MIT licensed. See [LICENSE](LICENSE).
