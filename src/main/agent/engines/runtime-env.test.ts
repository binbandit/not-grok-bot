import { expect, test } from "bun:test";
import { runtimeEnv } from "@/agent/engines/runtime-env";

/** A terminal set up to use Claude through Bedrock, an OpenAI proxy and a GitHub token. */
const terminal: NodeJS.ProcessEnv = {
  HOME: "/Users/sam",
  PATH: "/opt/homebrew/bin:/usr/bin:/bin",
  LANG: "en_US.UTF-8",
  LC_CTYPE: "UTF-8",
  HTTPS_PROXY: "http://proxy.corp:8080",
  NODE_EXTRA_CA_CERTS: "/etc/corp-ca.pem",
  CLAUDE_CODE_USE_BEDROCK: "1",
  AWS_PROFILE: "work",
  AWS_ACCESS_KEY_ID: "AKIA-not-real",
  ANTHROPIC_BASE_URL: "https://llm.corp.example",
  ANTHROPIC_MODEL: "us.anthropic.claude-opus",
  CLAUDE_CONFIG_DIR: "/Users/sam/.claude-work",
  OPENAI_BASE_URL: "https://openai-proxy.example",
  OPENAI_API_KEY: "sk-not-real",
  GH_TOKEN: "ghp_not_real",
  NODE_OPTIONS: "--require /tmp/hook.js",
  ELECTRON_RUN_AS_NODE: "1",
};

test("a runtime gets home, programs, locale and the network, and nothing that picks an account", () => {
  expect(runtimeEnv(terminal)).toEqual({
    HOME: "/Users/sam",
    PATH: "/opt/homebrew/bin:/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    LC_CTYPE: "UTF-8",
    HTTPS_PROXY: "http://proxy.corp:8080",
    NODE_EXTRA_CA_CERTS: "/etc/corp-ca.pem",
  });
});

test("an engine's own settings come on top", () => {
  expect(
    runtimeEnv(
      { HOME: "/Users/sam", CODEX_HOME: "/Users/sam/.codex" },
      {
        CODEX_HOME: "/app/Codex",
      }
    )
  ).toEqual({ HOME: "/Users/sam", CODEX_HOME: "/app/Codex" });
});
