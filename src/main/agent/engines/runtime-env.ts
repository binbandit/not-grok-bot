// The environment the Claude Code, Codex and Copilot CLIs run with. It's built
// from what a program needs to run as this user on this Mac, not copied from
// the app's own: started from a terminal, the app inherits whatever that shell
// exports, and plenty of it picks another account, provider or endpoint
// (CLAUDE_CODE_USE_BEDROCK with AWS credentials, ANTHROPIC_BASE_URL,
// CLAUDE_CONFIG_DIR, OPENAI_BASE_URL, GH_TOKEN) or loads code into the runtime
// (NODE_OPTIONS). A bot then bills the plan Settings shows however the app was opened.
// Claude Code's own connection, as the human set it up for their `claude`,
// comes from claude-setup.ts instead: their settings and login shell, not
// whichever terminal opened the app.

/** Where home, programs and temp files are, who the user is, and the locale. */
const SYSTEM = [
  "HOME",
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "TZ",
  "TERM",
  "__CF_USER_TEXT_ENCODING",
];

/** How to reach the internet, which many company networks need. */
export const NETWORK = [
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "all_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

const PASSED = new Set([...SYSTEM, ...NETWORK]);
const LOCALE = /^LC_[A-Z]+$/u;

/** The parts of `source` a runtime needs, plus the engine's `own` settings. */
export function runtimeEnv(
  source: NodeJS.ProcessEnv,
  own: Record<string, string> = {}
): Record<string, string> {
  const passed = Object.entries(source).flatMap(([name, value]) =>
    value !== undefined && (PASSED.has(name) || LOCALE.test(name))
      ? [[name, value] as const]
      : []
  );
  return { ...Object.fromEntries(passed), ...own };
}
