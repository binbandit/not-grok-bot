import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp, onboard } from "../helpers";
import { fakeLogs } from "./fake-logs";
import type { EngineId, Ledger } from "./ledger";
import type { BurnMock } from "./mock-models";

// Launches the app for a scenario with every bot thinking on one engine:
// - gateway: the AI SDK against the mock's Chat Completions
// - claude: the real `claude` CLI against the mock's Messages API (or, with
//   `real`, through it to the Anthropic endpoint in ~/.claude/settings.json)
// - codex: the real `codex app-server` against the mock's Responses API
// - copilot: the fake Copilot CLI, playing the same script
// The real CLIs run from launchers with a throwaway HOME and config folder and
// a fake key, so nothing of this Mac's own setup is read or written.

type Bridge = {
  ngb: { invoke: (method: string, ...args: unknown[]) => Promise<unknown> };
};

/** Calls the app's API the way its window does. */
export function invoke<T>(page: Page, method: string, ...args: unknown[]) {
  return page.evaluate(
    ([name, rest]) =>
      (globalThis as unknown as Bridge).ngb.invoke(name, ...rest),
    [method, args] as const
  ) as Promise<T>;
}

/** The real program on this Mac's PATH (the test runner's, not the app's fakes). */
function realProgram(name: string) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, name);
    if (dir.includes("ngb-e2e-")) {
      continue;
    }
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here.
    }
  }
  throw new Error(
    `${name} isn't installed, so the ${name} scenarios can't run.`
  );
}

const TRAILING_SLASH = /\/$/u;
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The Anthropic endpoint and token Claude Code uses on this Mac, read (never written) from its settings. */
export function claudeUpstream() {
  const settings = JSON.parse(
    readFileSync(join(homedir(), ".claude", "settings.json"), "utf8")
  ) as { env?: Record<string, string> };
  const baseUrl = settings.env?.ANTHROPIC_BASE_URL;
  const token = settings.env?.ANTHROPIC_AUTH_TOKEN;
  if (!(baseUrl && token)) {
    throw new Error(
      "~/.claude/settings.json has no gateway to measure against."
    );
  }
  return { baseUrl: baseUrl.replace(TRAILING_SLASH, ""), token };
}

/** Launchers for the real CLIs, pointed at the mock. Returns the folder to put first on PATH. */
function installLaunchers(root: string, mock: BurnMock) {
  const bin = join(root, "bin");
  const claudeHome = join(root, "claude-home");
  mkdirSync(bin, { recursive: true });
  mkdirSync(claudeHome, { recursive: true });
  writeFileSync(
    join(bin, "claude"),
    [
      "#!/bin/sh",
      // A throwaway home: none of this Mac's Claude Code settings, sessions or login.
      `export HOME=${quoted(claudeHome)} CLAUDE_CONFIG_DIR=${quoted(claudeHome)}`,
      `export ANTHROPIC_BASE_URL=${quoted(mock.origin)} ANTHROPIC_AUTH_TOKEN=burn-fake-token`,
      "export DISABLE_AUTOUPDATER=1",
      `exec ${quoted(realProgram("claude"))} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  const provider = `model_providers.burn={name="burn",base_url="${mock.origin}/v1",wire_api="responses",requires_openai_auth=true,supports_websockets=false}`;
  writeFileSync(
    join(bin, "codex"),
    [
      "#!/bin/sh",
      // The app gives Codex its own home; a fake API key there signs it in for the mock.
      `[ -f "$CODEX_HOME/auth.json" ] || printf '%s' '{"OPENAI_API_KEY":"sk-burn-fake"}' > "$CODEX_HOME/auth.json"`,
      `exec ${quoted(realProgram("codex"))} "$@" -c 'model_provider="burn"' -c ${quoted(provider)}`,
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  return bin;
}

export type Rig = {
  app: ElectronApplication;
  page: Page;
  engine: EngineId;
  ledger: Ledger;
  mock: BurnMock;
  dataDir: string;
  /** Where the fake gh keeps what GitHub says. */
  github: string;
  /** Starts counting the scenario: what the team did to set it up doesn't count. */
  begin: (scenario: string) => void;
  /** Counts what the fakes logged since `begin` (the mock counts the real CLIs' calls as they go). */
  collect: () => void;
  close: () => Promise<void>;
};

const MODELS: Record<EngineId, string> = {
  gateway: "mock-model",
  claude: "default",
  codex: "",
  copilot: "gpt-fake",
};

/** Tries to start the app this many times when onboarding gets stuck. */
const LAUNCH_TRIES = 3;

/**
 * The app, launched and onboarded on the mock gateway. A see-through window
 * sometimes gets no animation frames while the real CLIs start, so a click
 * in onboarding never sees its button settle; another launch gets past it.
 */
async function onboarded(mock: BurnMock, before: string[], github: string) {
  for (let attempt = 1; ; attempt++) {
    // biome-ignore lint/performance/noAwaitInLoops: one launch at a time.
    const launched = await launchApp({
      // The app starts a plan's CLI when it first looks for it (onboarding
      // does), so the real ones come first on PATH from the start.
      before,
      path: [join(import.meta.dirname, "..", "fake-gh")],
      env: {
        FAKE_GH_STATE: github,
        FAKE_COPILOT_USER: "sam-hub",
        FAKE_COPILOT_BRAIN: "1",
        FAKE_CODEX_SIGNED_IN: "1",
        FAKE_CODEX_BRAIN: "1",
        FAKE_CLAUDE_BRAIN: "1",
        FAKE_BURN_SHOP_URL: mock.shopUrl,
      },
    });
    writeFileSync(join(launched.dataDir, "fake-claude", "signed-in"), "");
    try {
      await onboard(launched.page, mock.gatewayUrl);
      return launched;
    } catch (error) {
      await launched.close();
      if (attempt >= LAUNCH_TRIES) {
        throw error;
      }
    }
  }
}

/**
 * Launches and onboards the app with the team on `engine`. `real` runs the
 * real Claude Code and Codex against the mock; otherwise every engine but the
 * gateway is its fake (as in the gate, which can't count on the CLIs).
 */
export async function launchRig(
  engine: EngineId,
  ledger: Ledger,
  mock: BurnMock,
  { real = true }: { real?: boolean } = {}
): Promise<Rig> {
  const root = mkdtempSync(join(tmpdir(), "ngb-burn-"));
  const github = join(root, "fake-gh.json");
  writeFileSync(
    github,
    JSON.stringify({ origin: "", prs: [], checks: {}, calls: [], runs: [] })
  );
  const cli = real && (engine === "claude" || engine === "codex");
  const before = cli ? [installLaunchers(root, mock)] : [];
  const launched = await onboarded(mock, before, github);
  const { app, page } = launched;
  await invoke(page, "saveGateway", {
    preset: "custom",
    baseURL: mock.gatewayUrl,
    apiKey: "burn-fake-key",
    model: MODELS.gateway,
    lightModel: "mock-light",
    vision: false,
  });
  if (engine !== "gateway") {
    await invoke(page, "saveSettings", {
      provider: engine,
      [engine]: { model: MODELS[engine] },
      // A turn that fails stays failed: a fallback would measure another engine.
      fallback: [],
    });
  }
  // The real CLIs' calls are counted as they reach the mock; the fakes' from their logs.
  const fakes = fakeLogs(launched.dataDir, MODELS[engine]);
  return {
    app,
    page,
    engine,
    ledger,
    mock,
    dataDir: launched.dataDir,
    github,
    begin(scenario) {
      ledger.begin(scenario, engine);
      fakes.mark();
    },
    collect() {
      if (!cli) {
        fakes.count(ledger, engine);
      }
    },
    async close() {
      await launched.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
