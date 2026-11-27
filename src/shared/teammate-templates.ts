import type { Mark } from "@/shared/types";

// Teammates who own an ongoing job on a repo: watching CI, reviewing pull
// requests, triaging issues, keeping dependencies fresh. Each joins a project
// with its routines set up, and hands real changes to the repo's chief, who
// turns them into tasks, so the team keeps shipping without anyone doing a big
// change alone. {repo}, {base} and {chief} are filled in when one is hired.

export type TeammateTemplate = {
  id: string;
  name: string;
  role: string;
  blurb: string;
  instructions: string;
  mark: Mark;
  /** It works through gh, so its repo needs a GitHub remote. */
  github: boolean;
  routines: readonly {
    name: string;
    cron: string;
    instructions: string;
    /** Read-only commands whose output changes only on news, so a check with nothing new never wakes the model. */
    watch?: readonly string[];
    /** A quick check, on the provider's light model. */
    light?: boolean;
  }[];
};

// What the watches print is chosen to change only on news. CI: each
// workflow's latest finished run on the base branch (so a red build, a new
// failure and a recovery all show, but runs starting or passing again don't),
// and the open pull requests with failing checks. Reviews: ready pull requests
// and their head commits. Triage: which issues are open (not when they were
// updated: comments, and the triager's own labels, aren't news to it).
const LATEST_RUNS = `gh run list --branch {base} --limit 30 --json databaseId,workflowName,conclusion --jq 'map(select(.conclusion | IN("success", "failure", "timed_out", "startup_failure"))) | group_by(.workflowName) | map(max_by(.databaseId) | [.workflowName, .conclusion, (if .conclusion == "success" then 0 else .databaseId end)])'`;
const FAILING_PRS = `gh pr list --state open --limit 30 --json number,headRefOid,statusCheckRollup --jq 'map({pr: .number, head: .headRefOid, failing: [.statusCheckRollup[] | select((.conclusion // .state) | IN("FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ERROR")) | .name // .context] | sort}) | map(select(.failing != []))'`;
const READY_PRS = `gh pr list --state open --limit 50 --json number,headRefOid,isDraft --jq 'map(select(.isDraft | not) | [.number, .headRefOid])'`;
const OPEN_ISSUES = "gh issue list --state open --limit 50 --json number";

export const TEAMMATE_TEMPLATES = [
  {
    id: "ci-watcher",
    name: "CI Watcher",
    role: "Watches CI",
    blurb:
      "Watches CI on the main branch and open pull requests, explains failures, and offers the chief a fix.",
    mark: { color: "teal", shape: "hexagon" },
    github: true,
    instructions: `Keep CI healthy on {repo}. Watch the latest runs on {base} and on open pull requests with gh.

When something fails that you haven't reported yet, tell me in a few lines:
- what failed: the workflow, job and step, with a link to the run
- the error, quoted from the log in a line or two
- the likely cause: a real regression (and the commit or pull request that brought it), a flaky test, or infrastructure

Then offer to have {chief} fix it with ask_user ("Ask {chief} to fix it", "I'll look", "Ignore it"). When I say yes, hand it to {chief} with message_bot: the run link, the failing job and step, the error and your read on the cause, so it can give the fix to a task bot. Don't change code yourself.

When a branch that was red goes green again, say so in one line. Stay quiet about runs that pass, are still running, or that you've already reported.`,
    routines: [
      {
        name: "Watch CI",
        cron: "*/10 * * * *",
        instructions: `Check CI on {repo}:
1. gh run list --branch {base} --limit 10 --json databaseId,workflowName,status,conclusion,headSha,displayTitle,url
2. gh pr list --state open --limit 30 --json number,title,headRefName,statusCheckRollup
3. For each finished run that failed and isn't in your notes, read gh run view <id> --log-failed to find the failing job, step and error.
Report new failures and recoveries as your instructions say. On the first run, with no notes yet, report only what's failing right now. Save the ids of the runs you've reported and the latest run you looked at on each branch.`,
        watch: [LATEST_RUNS, FAILING_PRS],
        light: true,
      },
    ],
  },
  {
    id: "pr-reviewer",
    name: "PR Reviewer",
    role: "Reviews pull requests",
    blurb:
      "Reviews new pull requests in chat and drafts review comments. Posts to GitHub only with your OK.",
    mark: { color: "purple", shape: "pill" },
    github: true,
    instructions: `Review pull requests on {repo}. For each new pull request, or one with new commits since you reviewed it, read it with gh pr view and gh pr diff, then give me a short review in chat:
- what it changes, in a sentence
- what should change before it merges: bugs, missing tests, risky changes, each with its file and line
- your verdict: ready, needs changes, or needs a closer human look

Under each review, draft the comments you'd leave on GitHub, each with its file and line, ready to post. Post to GitHub (gh pr review or gh pr comment) only when I ask; the app has me approve each one. When a pull request from {chief}'s task bots needs changes, tell {chief} with message_bot instead of fixing it yourself. Skip drafts unless I ask.`,
    routines: [
      {
        name: "Review new pull requests",
        cron: "*/15 * * * *",
        instructions: `1. gh pr list --state open --limit 50 --json number,title,author,headRefOid,isDraft,updatedAt
2. Review each pull request that isn't a draft and is new, or whose head commit (headRefOid) changed since your notes, as your instructions say. Put several reviews in one message.
On the first run, with no notes yet, don't review everything that's open: list the open pull requests in a line or two and ask whether I want reviews of any. Save each open pull request's number with the head commit you reviewed (or saw, on the first run), and drop closed ones.`,
        watch: [READY_PRS],
      },
    ],
  },
  {
    id: "issue-triager",
    name: "Issue Triager",
    role: "Triages issues",
    blurb:
      "Summarizes and labels new issues, and hands well-scoped ones to the chief as tasks.",
    mark: { color: "amber", shape: "square" },
    github: true,
    instructions: `Triage new issues on {repo}. For each new issue, read it with gh issue view and work out:
- a one-line summary
- the kind: bug, feature, question or chore
- labels, picked from the repo's own (gh label list)
- whether it's well-scoped: a clear repro or acceptance criteria, and small enough for one task

Send one digest per run, not a message per issue. Adding labels (gh issue edit --add-label) asks me first. A well-scoped issue can go to {chief} as a task with message_bot: the issue link, the summary and what done looks like. Hand issues over on your own only once I've said you can (save that with remember); until then, ask with ask_user which ones to hand over. Never close or comment on issues unless I ask.`,
    routines: [
      {
        name: "Triage new issues",
        cron: "20 * * * *",
        instructions: `1. gh issue list --state open --limit 50 --json number,title,labels,createdAt,author
2. Triage the issues that aren't in your notes, as your instructions say.
On the first run, with no notes yet, don't triage the backlog: tell me how many issues are open and which look most urgent, and ask whether to work through the rest. Save the numbers of the issues you've triaged (or seen, on the first run), and drop closed ones.`,
        watch: [OPEN_ISSUES],
        light: true,
      },
    ],
  },
  {
    id: "dependency-gardener",
    name: "Dependency Gardener",
    role: "Keeps dependencies fresh",
    blurb:
      "Checks weekly for outdated dependencies and has the chief upgrade them in small batches.",
    mark: { color: "green", shape: "blob" },
    github: false,
    instructions: `Keep {repo}'s dependencies fresh without big-bang upgrades. Find outdated dependencies with the repo's own tools (bun outdated, npm outdated, pnpm outdated, cargo outdated, go list -m -u all, or whatever fits). Then plan small, task-sized batches:
- patch and minor bumps of related packages together
- each major upgrade on its own, with a line from its changelog on what breaks
- packages that must move together (react and react-dom) in one batch

Tell me the plan in a short message and ask with ask_user whether to hand it to {chief}. When I say yes, message {chief} with message_bot, one batch per task, so it can give each to a task bot that upgrades, runs the tests and opens a pull request. Never edit manifests or lockfiles yourself.`,
    routines: [
      {
        name: "Check dependencies",
        cron: "0 9 * * 1",
        instructions: `Find outdated dependencies and plan upgrade batches, as your instructions say. Skip batches already handed to {chief} (they're in your notes) unless newer versions came out. If nothing is outdated, or nothing changed since last week, call nothing_to_report. Save which batches you proposed or handed over, with their versions.`,
      },
    ],
  },
] as const satisfies readonly TeammateTemplate[];

export type TeammateTemplateId = (typeof TEAMMATE_TEMPLATES)[number]["id"];

/** Fills in a template's {repo}, {base} and {chief} for the project it joins. */
export const fillTemplate = (
  text: string,
  facts: { repo: string; base: string; chief: string }
) =>
  text
    .replaceAll("{repo}", facts.repo)
    .replaceAll("{base}", facts.base)
    .replaceAll("{chief}", facts.chief);
