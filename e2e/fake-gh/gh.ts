import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

// A stand-in for the GitHub CLI in the e2e tests, backed by a bare repo as
// origin and a JSON file the test reads and changes (FAKE_GH_STATE). It
// speaks just the gh the app uses: opening, reading and merging pull requests,
// the repo's merge methods, the GraphQL query for a commit's checks, who's
// signed in (for their photo), and listing runs, pull requests and issues (for
// routines that watch them).

export type FakePullRequest = {
  number: number;
  head: string;
  base: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  /** The head it merged at, once merged. */
  mergedHead?: string;
  /** How many more times GitHub answers that it hasn't worked out mergeability yet. */
  unknownFor?: number;
};

export type FakeGitHub = {
  /** The bare repo that stands in for GitHub. */
  origin: string;
  prs: FakePullRequest[];
  /** Check rollup state per commit (SUCCESS, PENDING, FAILURE); `default` for any other. */
  checks: Record<string, string>;
  /** Every call, as its arguments. */
  calls: string[][];
  /** Who's signed in, as `gh api user` answers. */
  user?: { login: string; name?: string; avatar_url: string };
  /** Workflow runs, newest first, as `gh run list` answers. */
  runs?: FakeRun[];
  /** Open issues, as `gh issue list` answers. */
  issues?: { number: number; title: string }[];
};

export type FakeRun = {
  databaseId: number;
  workflowName: string;
  headBranch: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: "" | "success" | "failure" | "cancelled";
};

const URL_BASE = "https://github.com/acme/demo/pull/";

const stateFile = process.env.FAKE_GH_STATE ?? "";
/** A lock older than this was left by a call that died holding it. */
const STALE_LOCK_MS = 10_000;
const read = () => JSON.parse(readFileSync(stateFile, "utf8")) as FakeGitHub;
/** Lands whole: renamed into place, so a reader never sees half a file. */
function write(state: FakeGitHub) {
  const temp = `${stateFile}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(state, null, 2));
  renameSync(temp, stateFile);
}

/**
 * The app runs gh calls at once and each one rewrites the state, so they take
 * turns: one that read before another wrote would undo it (a merge, a check).
 * The test's changes take the same turn (project-helpers.ts).
 */
function takeTurn() {
  const lock = `${stateFile}.lock`;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  while (!tryMkdir(lock)) {
    const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    if (since !== undefined && Date.now() - since > STALE_LOCK_MS) {
      rmSync(lock, { recursive: true, force: true });
    }
    Atomics.wait(pause, 0, 0, 5);
  }
  process.on("exit", () => rmSync(lock, { recursive: true, force: true }));
}

/** Whether this made the folder, so this call holds what it stands for. */
function tryMkdir(path: string) {
  try {
    mkdirSync(path);
    return true;
  } catch {
    return false;
  }
}

const flag = (args: string[], name: string) =>
  args.includes(name) ? (args[args.indexOf(name) + 1] ?? "") : "";
/** `-f key=value` and `-F key=value` pairs, as gh api takes them. */
const fields = (args: string[]) =>
  Object.fromEntries(
    args.flatMap((arg, i) => {
      const previous = args[i - 1];
      if (previous !== "-f" && previous !== "-F") {
        return [];
      }
      const at = arg.indexOf("=");
      return [[arg.slice(0, at), arg.slice(at + 1)]];
    })
  );

const git = (origin: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=GitHub",
      "-c",
      "user.email=noreply@github.com",
      "--git-dir",
      origin,
      ...args,
    ],
    { encoding: "utf8" }
  ).trim();

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

// Without a state file this is a GitHub CLI nobody has signed in to.
if (!stateFile) {
  fail(
    "You are not logged into any GitHub hosts. To log in, run: gh auth login"
  );
}
takeTurn();
const github = read();
const argv = process.argv.slice(2);
github.calls.push(argv);
write(github);

const findPr = (url: string) =>
  github.prs.find((pr) => `${URL_BASE}${pr.number}` === url) ??
  fail(`no pull requests found for ${url}`);
const headOf = (pr: FakePullRequest) =>
  pr.mergedHead ?? git(github.origin, "rev-parse", `refs/heads/${pr.head}`);
const [group, action] = argv;

if (group === "pr" && action === "create") {
  const pr: FakePullRequest = {
    number: github.prs.length + 1,
    head: flag(argv, "--head"),
    base: flag(argv, "--base"),
    state: "OPEN",
  };
  github.prs.push(pr);
  write(github);
  process.stdout.write(`${URL_BASE}${pr.number}\n`);
} else if (group === "pr" && action === "view") {
  const pr = findPr(argv[2] ?? "");
  const answer: Record<string, unknown> = {
    state: pr.state,
    headRefOid: headOf(pr),
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
  };
  if (pr.unknownFor && flag(argv, "--json").includes("mergeable")) {
    // Asking is what gets GitHub to work it out.
    pr.unknownFor--;
    write(github);
    answer.mergeable = "UNKNOWN";
    answer.mergeStateStatus = "UNKNOWN";
  }
  const wanted = flag(argv, "--json").split(",");
  process.stdout.write(
    JSON.stringify(
      Object.fromEntries(wanted.map((key) => [key, answer[key] ?? null]))
    )
  );
} else if (group === "pr" && action === "merge") {
  const pr = findPr(argv[2] ?? "");
  const head = headOf(pr);
  const expected = flag(argv, "--match-head-commit");
  if (expected && expected !== head) {
    fail("GraphQL: Head branch was modified. Review and try the merge again.");
  }
  if (pr.unknownFor) {
    fail("GraphQL: Base branch was modified. Review and try the merge again.");
  }
  // A squash merge: one new commit on the base with the head's files.
  const base = git(github.origin, "rev-parse", `refs/heads/${pr.base}`);
  const squashed = git(
    github.origin,
    "commit-tree",
    `${head}^{tree}`,
    "-p",
    base,
    "-m",
    `Squashed #${pr.number}`
  );
  git(github.origin, "update-ref", `refs/heads/${pr.base}`, squashed);
  pr.state = "MERGED";
  pr.mergedHead = head;
  write(github);
} else if (group === "repo" && action === "view") {
  process.stdout.write(
    JSON.stringify({
      viewerDefaultMergeMethod: "SQUASH",
      squashMergeAllowed: true,
      mergeCommitAllowed: true,
      rebaseMergeAllowed: true,
    })
  );
} else if (group === "api" && action === "user") {
  if (!github.user) {
    fail("gh: Requires authentication (HTTP 401)");
  }
  process.stdout.write(JSON.stringify(github.user));
} else if (group === "api" && action === "graphql") {
  const { number = "", sha = "" } = fields(argv);
  const pr = findPr(`${URL_BASE}${number}`);
  const rollup = github.checks[sha] ?? github.checks.default;
  process.stdout.write(
    JSON.stringify({
      data: {
        repository: {
          pullRequest: { headRefOid: headOf(pr) },
          object: {
            committedDate: "2026-01-01T00:00:00Z",
            statusCheckRollup: rollup ? { state: rollup } : null,
          },
        },
      },
    })
  );
} else if (
  (group === "run" || group === "pr" || group === "issue") &&
  action === "list"
) {
  // Like gh, each item has just the --json fields asked for. --jq is ignored.
  const all: Record<string, unknown>[] =
    group === "run"
      ? (github.runs ?? []).filter(
          (run) =>
            !flag(argv, "--branch") || run.headBranch === flag(argv, "--branch")
        )
      : group === "pr"
        ? github.prs
            .filter((pr) => pr.state === "OPEN")
            .map((pr) => ({
              number: pr.number,
              headRefOid: headOf(pr),
              headRefName: pr.head,
              isDraft: false,
              statusCheckRollup: [],
            }))
        : (github.issues ?? []);
  const limit = Number(flag(argv, "--limit") || 30);
  const wanted = flag(argv, "--json").split(",");
  process.stdout.write(
    JSON.stringify(
      all
        .slice(0, limit)
        .map((item) =>
          Object.fromEntries(wanted.map((key) => [key, item[key] ?? null]))
        )
    )
  );
} else {
  fail(`fake gh doesn't know: gh ${argv.join(" ")}`);
}
