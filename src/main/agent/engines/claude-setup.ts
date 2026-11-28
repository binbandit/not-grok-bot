import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { Settings } from "@anthropic-ai/claude-agent-sdk";
import { NETWORK, runtimeEnv } from "@/agent/engines/runtime-env";
import { MASK } from "@/redact";

// How the human's own `claude` reaches a model, so bots reach it the same way.
// Bots run Claude Code with no setting sources, which keeps the human's hooks,
// MCP servers, plugins, permissions, CLAUDE.md and session picks (model,
// effort) away from them, but also drops the connection in their user
// settings: a gateway's base URL and token, Bedrock or Vertex, an API key
// helper. This puts back exactly that part, read afresh for every run, so an
// edit to settings.json applies to the next turn without a restart.
//
// Managed settings need nothing from here: Claude Code reads that tier itself
// whatever the sources, and it wins over what's handed over here, as it does
// over user settings.

/** Settings that run a command for a credential. Commands, not secrets, so they can go on Claude Code's command line. */
const HELPERS = [
  "apiKeyHelper",
  "proxyAuthHelper",
  "awsCredentialExport",
  "awsAuthRefresh",
  "gcpAuthRefresh",
] as const satisfies readonly (keyof Settings)[];

type Helpers = Pick<Settings, (typeof HELPERS)[number]>;

/**
 * Environment variables that decide which endpoint Claude Code calls and how
 * it proves who it is: Anthropic's API or a gateway in front of it, a Claude
 * plan's long-lived token, Bedrock, Vertex or Foundry, and the client
 * certificate, proxy and CA a company network needs. `ANTHROPIC_MODEL` and
 * effort stay out: bots think with the model the app picked for them.
 */
const CONNECTION = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_API_KEY_HELPER_TTL_MS",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
  // Gateways that turn away Anthropic's beta headers need this to answer at all.
  "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS",
  "CLAUDE_CODE_CLIENT_CERT",
  "CLAUDE_CODE_CLIENT_KEY",
  "CLAUDE_CODE_CLIENT_KEY_PASSPHRASE",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
  "CLAUDE_CODE_SKIP_VERTEX_AUTH",
  "CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_VERTEX_BASE_URL",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "ANTHROPIC_FOUNDRY_RESOURCE",
  "CLOUD_ML_REGION",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CONFIG",
  ...NETWORK,
]);

/**
 * AWS and Azure credentials, Vertex's per-model regions, and the model each
 * alias ("opus", "haiku") means there, which a cloud or gateway names its own way.
 */
const CONNECTION_FAMILY =
  /^(?:AWS_|AZURE_|VERTEX_REGION_|ANTHROPIC_DEFAULT_[A-Z\d]+_MODEL|ANTHROPIC_SMALL_FAST_MODEL)/u;

export const isConnectionVariable = (name: string) =>
  CONNECTION.has(name) || CONNECTION_FAMILY.test(name);

/** Values worth masking by value: none has a shape to find it by. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE/u;
/** Shorter values ("1", a region) would mask ordinary words. */
const SECRET_MIN_LENGTH = 8;

/** Claude Code's reading of a yes in the environment. */
const TRUTHY = /^(?:1|true|yes|on)$/iu;
const ANTHROPIC_API = "api.anthropic.com";

export type ClaudeSetup = {
  /** What goes in Claude Code's environment, on top of what any program needs. */
  env: Record<string, string>;
  /** The credential helpers, as settings for Claude Code's flag tier. */
  settings: Helpers;
  /** The values to mask should a gateway or Claude Code quote one back. */
  secrets: string[];
  /**
   * Where Claude Code reaches Claude when it isn't Anthropic's API on the
   * plan's own sign-in: a gateway's host, a cloud's name, "Anthropic's API"
   * for a key of its own. Never more of a URL than its host.
   */
  via: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function hostOf(url: string | undefined) {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
}

/** Each header's value in ANTHROPIC_CUSTOM_HEADERS ("Name: value", a line each). */
const headerValues = (headers = "") =>
  headers.split("\n").map((line) => line.slice(line.indexOf(":") + 1).trim());

/** See `ClaudeSetup.via`. Partial, since any name may be missing from `env`. */
function viaOf(env: Partial<Record<string, string>>, helpers: Helpers) {
  // In the order Claude Code picks a provider.
  if (TRUTHY.test(env.CLAUDE_CODE_USE_BEDROCK ?? "")) {
    return "Amazon Bedrock";
  }
  if (TRUTHY.test(env.CLAUDE_CODE_USE_VERTEX ?? "")) {
    return "Google Vertex AI";
  }
  if (TRUTHY.test(env.CLAUDE_CODE_USE_FOUNDRY ?? "")) {
    return "Microsoft Foundry";
  }
  const host = hostOf(env.ANTHROPIC_BASE_URL);
  if (host && host !== ANTHROPIC_API) {
    return host;
  }
  return env.ANTHROPIC_API_KEY ||
    env.ANTHROPIC_AUTH_TOKEN ||
    helpers.apiKeyHelper
    ? "Anthropic's API"
    : null;
}

/**
 * The connection in a user settings file (`settings`, parsed) and the login
 * shell's `exports`. As in Claude Code, the settings' env wins over the shell's.
 */
export function connectionOf(
  exports: Record<string, string>,
  settings: unknown
): ClaudeSetup {
  const file = isRecord(settings) ? settings : {};
  const written = isRecord(file.env) ? file.env : {};
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...exports, ...written })) {
    if (typeof value === "string" && isConnectionVariable(name)) {
      env[name] = value;
    }
  }
  const helpers: Helpers = {};
  for (const key of HELPERS) {
    const command = file[key];
    if (typeof command === "string" && command.trim()) {
      helpers[key] = command;
    }
  }
  const secrets = [
    ...Object.entries(env).flatMap(([name, value]) =>
      SECRET_NAME.test(name) ? [value] : []
    ),
    ...headerValues(env.ANTHROPIC_CUSTOM_HEADERS),
  ].filter((value) => value.length >= SECRET_MIN_LENGTH);
  return { env, settings: helpers, secrets, via: viaOf(env, helpers) };
}

/** `text` with any of the connection's secrets masked. */
export const masked = (text: string, { secrets }: ClaudeSetup) =>
  secrets.reduce((current, secret) => current.replaceAll(secret, MASK), text);

/**
 * Which connection a run used, to tell whether it's the one a turn found
 * turned away. A digest, so no copy of a key outlives the run.
 */
export const fingerprintOf = ({ env, settings }: ClaudeSetup) =>
  createHash("sha256")
    .update(JSON.stringify([env, settings]))
    .digest("hex");

/** Comes before the environment in the shell's output, after whatever its startup files print. */
const MARK = "__NGB_EXPORTS__";

/** The connection variables in a shell's `env -0` output, or null when it never got that far. */
export function exportsIn(output: string): Record<string, string> | null {
  const start = output.indexOf(MARK);
  if (start < 0) {
    return null;
  }
  const exports: Record<string, string> = {};
  for (const pair of output.slice(start + MARK.length).split("\0")) {
    const equals = pair.indexOf("=");
    const name = pair.slice(0, equals);
    if (equals > 0 && isConnectionVariable(name)) {
      exports[name] = pair.slice(equals + 1);
    }
  }
  return exports;
}

const SHELL_TIMEOUT_MS = 10_000;

function loginShell() {
  try {
    return userInfo().shell || "/bin/zsh";
  } catch {
    return "/bin/zsh";
  }
}

/** What `flags` (an interactive login shell, say) exports. */
function readShell(flags: string[]) {
  const shell = loginShell();
  return new Promise<Record<string, string> | null>((resolve) => {
    const child = execFile(
      shell,
      [...flags, `printf '%s' ${MARK}; /usr/bin/env -0`],
      {
        // The shell builds the rest from its startup files.
        env: runtimeEnv(process.env, { SHELL: shell }),
        timeout: SHELL_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      },
      // A startup file that fails still leaves an environment to read.
      (_error, stdout) => resolve(exportsIn(stdout))
    );
    child.stdin?.end();
  });
}

/**
 * What the human's login shell exports for Claude Code, as their terminal's
 * `claude` would see it. Interactive first, since that's where most people
 * export things (.zshrc); a shell whose interactive start hands off to another
 * (`exec fish` in .zshrc) never prints, so then as a plain login shell.
 * NGB_KEEP_PATH, which keeps the e2e tests from borrowing the login shell's
 * PATH, keeps them from reading the human's exports too.
 */
async function loginShellExports() {
  if (process.env.NGB_KEEP_PATH || process.platform === "win32") {
    return {};
  }
  return (
    (await readShell(["-i", "-l", "-c"])) ??
    (await readShell(["-l", "-c"])) ??
    {}
  );
}

let shellExports: Promise<Record<string, string>> | null = null;

/** Claude Code's user settings folder. NGB_CLAUDE_CONFIG_DIR is for the e2e tests, which never read the human's. */
const configDir = () =>
  process.env.NGB_CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

function userSettings(): unknown {
  try {
    return JSON.parse(readFileSync(join(configDir(), "settings.json"), "utf8"));
  } catch {
    // Missing or not JSON, which Claude Code skips too.
    return null;
  }
}

/**
 * Claude Code's connection on this Mac. settings.json is small and read
 * every time; the login shell is slow to start, so it's read once and again
 * when `fresh` (a status check, which is when the human looks).
 */
export async function claudeSetup({ fresh = false } = {}) {
  if (fresh || !shellExports) {
    shellExports = loginShellExports();
  }
  return connectionOf(await shellExports, userSettings());
}
