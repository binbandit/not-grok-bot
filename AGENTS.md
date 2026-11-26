# Not Grok Bot: notes for agents

Read README.md first. This file is what to build toward and how we work.

## Who it's for

Power developers who love Grok Bot and want to ship at a scale no one person
can: thousands of pull requests a month. They lead a team of AI engineers by
text, the way a tech lead runs a team: set direction, decide what matters,
approve by policy, read summaries. The team does the rest. They get it on
their own terms: any model, local data, an app they can hack.

## What we build (and what we don't)

- **Teammates, not sessions.** Bots have an identity, memory and ongoing
  responsibilities that outlast any one conversation. Never make the human
  manage sessions, terminals, worktrees or queues.
- **Chat is the interface.** New capability shows up as something a bot can
  do and talk about, not as a new dashboard. Controls stay light and live in
  a bot's details or in Settings.
- **Not another agent harness or orchestrator.** There are a million of those
  (t3code, Conductor, Herdr and more) with session lists, diff consoles,
  terminal grids and merge dashboards. We don't compete with them. Our
  experience is a team you lead by chat: a project's chief owns its repo,
  and branches, worktrees and sessions are its business, not the human's.
- **Scale by delegation, not by more screens.** Nobody reviews a thousand
  diffs or clicks a thousand approvals. Chiefs plan, run many task bots at
  once, review their work and merge what the human's policy allows. The human
  sees digests and only the exceptions that need judgment. Any design that
  needs the human once per pull request doesn't scale; find the policy, the
  batch, or the summary instead.
- **Proactive.** Teammates own jobs (watch CI, review PRs, triage issues,
  keep dependencies fresh), speak up when something matters and stay quiet
  when nothing changed.
- **Hackable and open.** Any model (an AI gateway, a Claude plan, a ChatGPT
  plan, a GitHub Copilot plan). Mods that can change anything, including the UI. Bots as files
  people can share. Bots reachable from the terminal, scripts, CI, and other
  agents over MCP. Data stays on the Mac.
- **The Grok Bot feel.** Messages-like polish, marks with personality, and
  pixel-perfect light and dark mode. If something looks off, fix it.
- **Safe by default.** Anything risky waits for approval. Bots stay inside
  their workspace. Secrets never reach logs, exports or other services.

## How we work

- Stack: Electron, React 19, Tailwind 4, Zustand, AI SDK 7, the Claude Agent
  SDK, `codex app-server`, the Copilot SDK, SQLite (`node:sqlite`). Bun for
  scripts.
- Layout: `src/main` (the main process and the source of truth),
  `src/main/agent` (runner, tools, instructions, approvals),
  `src/main/agent/engines` (gateway, Claude, Codex, Copilot), `src/renderer`,
  and `src/shared` (types and the typed `Api` contract).
- Gate before any commit: `bun run gate` (lint, types, unit tests, then the
  end-to-end tests). It exits non-zero if anything fails; check that, not grep.
  Fix whatever fails, even if you didn't cause it.
- Tests: unit tests for pure modules (`src/**/*.test.ts`, no Electron
  imports) and end-to-end specs that drive the real app (`e2e/*.spec.ts`,
  with the scripted gateway in `e2e/mock-gateway.ts` and the fake Codex and
  Copilot in `e2e/fake-codex/` and `e2e/fake-copilot/`). Reproduce a bug end
  to end before fixing it.
- Verify like a user: run the app, take screenshots and look at them. Launch it
  with `NGB_BACKGROUND=1` (the e2e helpers do) so test windows never take focus
  from the person using the Mac.
- Code: strict TypeScript without `any`, `@/` imports, kebab-case file
  names, comments that explain why, never the em dash.
- Commits: conventional messages, no co-author or agent attribution.
