import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { runtimeEnv } from "@/agent/engines/runtime-env";
import { nameLooksSecret } from "@/packs/secrets";
import type { KnownSecret } from "@/redact";
import { redactShapes, rememberSecrets } from "@/redact";

// The human's own shell environment: what their terminal has once their
// startup files ran (exports, tokens, PATH additions), whichever shell their
// account uses (zsh, bash or fish). Bots' commands, routine watches and the
// app's own git and gh calls run with it, so they see what the human's
// terminal sees. The plans' apps don't: their environments are allowlisted
// (runtime-env.ts, claude-setup.ts).
//
// Reading it means starting the human's shell, which can take seconds, so it
// happens in the background from launch and is kept. Only what comes before
// that first read is done waits for it (a command, a plan's status). A command
// that finds it older than a few minutes still runs with it and has it read
// again for the next, so a new export shows up soon without anyone waiting.

/** Come before and after the environment in the shell's output, so what startup files print around it doesn't count. */
const START = "__NGB_ENV__";
const END = "__NGB_ENV_END__";
const COMMAND = `printf '%s' ${START}; /usr/bin/env -0; printf '%s' ${END}`;

/** The variables in a shell's `env -0` output, or null when it never got that far. */
export function envIn(output: string): Record<string, string> | null {
  const start = output.indexOf(START);
  const end = output.lastIndexOf(END);
  if (start < 0 || end < start) {
    return null;
  }
  const vars: Record<string, string> = {};
  for (const pair of output.slice(start + START.length, end).split("\0")) {
    const equals = pair.indexOf("=");
    if (equals > 0) {
      vars[pair.slice(0, equals)] = pair.slice(equals + 1);
    }
  }
  return vars;
}

/** Variables that belong to one shell session (its folder, its depth, its last command), not to the human's setup. */
const SESSION = new Set(["PWD", "OLDPWD", "SHLVL", "_"]);

/** What commands run with: the app's environment with the human's shell's on top. */
export function commandEnvOf(
  app: NodeJS.ProcessEnv,
  shell: Record<string, string>
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...app, ...shell })) {
    if (value !== undefined && !SESSION.has(name)) {
      env[name] = value;
    }
  }
  return env;
}

/** PGPASSWORD and HOMEBREW_GITHUB_API_TOKEN, as well as the names a pack takes for secrets. */
const SECRET_PART = /TOKEN|KEY|SECRET|PASSW(?:OR)?D|PASSPHRASE|CREDENTIAL/iu;
/** Shorter values ("1", a region) would mask ordinary words. */
const SECRET_MIN_LENGTH = 8;

/**
 * The secrets in an environment, to mask in what commands print: values of
 * variables named for one, and values that are one by their look (a URL with
 * a password). A value under two names is masked as the first.
 */
export function secretsIn(env: Record<string, string>): KnownSecret[] {
  const named = new Map<string, string>();
  for (const name of Object.keys(env).sort()) {
    const value = env[name] ?? "";
    if (
      value.length >= SECRET_MIN_LENGTH &&
      !named.has(value) &&
      (SECRET_PART.test(name) ||
        nameLooksSecret(name) ||
        redactShapes(value) !== value)
    ) {
      named.set(value, name);
    }
  }
  return Array.from(named, ([value, name]) => ({ name, value }));
}

const SHELL_TIMEOUT_MS = 10_000;
const OUTPUT_LIMIT = 4 * 1024 * 1024;

/** The human's login shell. NGB_LOGIN_SHELL stands one in for the e2e tests. */
function loginShell() {
  if (process.env.NGB_LOGIN_SHELL) {
    return process.env.NGB_LOGIN_SHELL;
  }
  try {
    return userInfo().shell || "/bin/zsh";
  } catch {
    return "/bin/zsh";
  }
}

/** The PATH the app was opened with: each read starts from it, so what startup files add never piles up. */
const LAUNCH_PATH = process.env.PATH;

/** After the shell exits, how long to wait for the last of its output. */
const DRAIN_MS = 100;

/** What `shell`, started with `flags` (an interactive login shell, say), exports. */
function readShell(shell: string, flags: readonly string[]) {
  return new Promise<Record<string, string> | null>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, [...flags, COMMAND], {
        // The shell builds the rest from its startup files. An interactive one
        // could wait on an open stdin, so it gets none.
        env: runtimeEnv(
          { ...process.env, PATH: LAUNCH_PATH },
          { SHELL: shell }
        ),
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolve(null);
      return;
    }
    let output = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), SHELL_TIMEOUT_MS);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
      if (output.length > OUTPUT_LIMIT) {
        child.kill("SIGKILL");
        resolve(null);
      } else if (output.includes(END)) {
        // Done, even if the shell takes its time to exit.
        resolve(envIn(output));
      }
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    // A startup file that fails still leaves an environment to read. Something
    // it started in the background can hold the output open, so the shell
    // exiting is the end, not the output closing.
    child.on("exit", () => {
      clearTimeout(timer);
      setTimeout(() => resolve(envIn(output)), DRAIN_MS);
    });
  });
}

/**
 * Interactive first, since that's where most people export things (.zshrc,
 * fish's `status is-interactive`); a shell whose interactive start hands off
 * to another (`exec fish` in .zshrc) never prints, so then as a plain login
 * shell. Null when neither got that far.
 */
export async function readLoginShell(
  shell = loginShell()
): Promise<Record<string, string> | null> {
  return (
    (await readShell(shell, ["-i", "-l", "-c"])) ??
    (await readShell(shell, ["-l", "-c"]))
  );
}

/** What a command runs with. */
export type CommandEnvironment = {
  env: Record<string, string>;
  /** The secrets in `env`, masked in what a command prints. */
  secrets: readonly KnownSecret[];
  /** The human's shell couldn't be read, so commands start as login shells to find their PATH. */
  login: boolean;
};

type ShellRead = {
  at: number;
  /** What the human's shell exports; null until a read worked. */
  vars: Record<string, string> | null;
};

/** Long enough that commands don't start the human's shell each time, short enough that a new export shows up soon. */
const FRESH_MS = 5 * 60_000;

let reads = false;
let latest: ShellRead | null = null;
let reading: Promise<ShellRead> | null = null;

/**
 * The app's environment as it is now (a test may have put a fake gh on its
 * PATH) with the shell's on top. Its secrets are what redact() masks by value.
 */
function environmentOf({ vars }: ShellRead): CommandEnvironment {
  const env = commandEnvOf(process.env, vars ?? {});
  const secrets = secretsIn(env);
  rememberSecrets(secrets);
  return { env, secrets, login: vars === null };
}

/** A read's outcome. One that failed keeps what an earlier one found. */
function settle(found: Record<string, string> | null): ShellRead {
  const vars = found ?? latest?.vars ?? null;
  // The app's own PATH becomes the human's too, so the plans' apps, MCP
  // servers and mods find what their terminal would. Not with NGB_KEEP_PATH:
  // the e2e tests put fakes first.
  if (vars?.PATH && !process.env.NGB_KEEP_PATH) {
    process.env.PATH = vars.PATH;
  }
  const settled = { at: Date.now(), vars };
  environmentOf(settled);
  return settled;
}

function read() {
  reading ??= (async () => {
    // With NGB_KEEP_PATH (the e2e tests) the human's shell is never read; a stand-in one is.
    const skip =
      !reads ||
      process.platform === "win32" ||
      (process.env.NGB_KEEP_PATH && !process.env.NGB_LOGIN_SHELL);
    try {
      latest = settle(skip ? {} : await readLoginShell());
      return latest;
    } finally {
      reading = null;
    }
  })();
  return reading;
}

/** The latest read, starting another when it's older than `maxAgeMs`, or waiting for the first. */
function current(maxAgeMs: number) {
  if (!latest) {
    return read();
  }
  if (Date.now() - latest.at > maxAgeMs) {
    void read();
  }
  return Promise.resolve(latest);
}

/**
 * Starts reading the human's shell, in the background, and lets later reads
 * happen. Only the app does this at launch: anything else (the unit tests)
 * runs commands with the environment it was started with.
 */
export function useLoginShell() {
  reads = true;
  void read();
}

/**
 * What the human's shell exports ({} when it can't be read). Read once and
 * kept; `fresh` reads it again and waits for that (a status check, which is
 * when the human looks).
 */
export async function shellEnvironment({ fresh = false } = {}) {
  const { vars } = await (fresh ? read() : current(Number.POSITIVE_INFINITY));
  return vars ?? {};
}

/** The environment for a command: the human's, as their terminal has it. */
export async function commandEnvironment() {
  return environmentOf(await current(FRESH_MS));
}
