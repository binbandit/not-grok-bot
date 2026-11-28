import { describe, expect, test } from "bun:test";
import {
  connectionOf,
  exportsIn,
  fingerprintOf,
  masked,
} from "@/agent/engines/claude-setup";

/** A user settings file with a gateway, and plenty that isn't the connection. */
const settings = {
  env: {
    ANTHROPIC_BASE_URL: "https://llm.corp.example/anthropic",
    ANTHROPIC_AUTH_TOKEN: "gw-token-0123456789",
    ANTHROPIC_CUSTOM_HEADERS: "X-Team: web\nX-Gateway-Key: hdr-secret-9876",
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "corp-opus",
    ANTHROPIC_MODEL: "opus[1m]",
    CLAUDE_CODE_EFFORT_LEVEL: "max",
    DISABLE_PROMPT_CACHING: "1",
    NODE_OPTIONS: "--require /tmp/hook.js",
    HTTPS_PROXY: "http://proxy.corp:8080",
  },
  apiKeyHelper: "~/bin/corp-key",
  hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] },
  mcpServers: { linear: { command: "linear-mcp" } },
  permissions: { allow: ["Bash(*)"] },
  model: "opus",
  effortLevel: "xhigh",
  statusLine: { type: "command", command: "status.sh" },
};

describe("connectionOf", () => {
  test("hands over how Claude Code reaches a model, and nothing else of the settings", () => {
    const setup = connectionOf({}, settings);
    expect(setup.env).toEqual({
      ANTHROPIC_BASE_URL: "https://llm.corp.example/anthropic",
      ANTHROPIC_AUTH_TOKEN: "gw-token-0123456789",
      ANTHROPIC_CUSTOM_HEADERS: "X-Team: web\nX-Gateway-Key: hdr-secret-9876",
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "corp-opus",
      HTTPS_PROXY: "http://proxy.corp:8080",
    });
    expect(setup.settings).toEqual({ apiKeyHelper: "~/bin/corp-key" });
    expect(setup.via).toBe("llm.corp.example");
  });

  test("the settings' env wins over the login shell's, as in Claude Code", () => {
    const setup = connectionOf(
      { ANTHROPIC_BASE_URL: "https://old.example", AWS_PROFILE: "work" },
      { env: { ANTHROPIC_BASE_URL: "https://new.example" } }
    );
    expect(setup.env).toEqual({
      ANTHROPIC_BASE_URL: "https://new.example",
      AWS_PROFILE: "work",
    });
  });

  test("names the cloud, Anthropic's API for a key of its own, or nothing for the plan", () => {
    const via = (env: Record<string, string>) => connectionOf(env, null).via;
    expect(via({ CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1" })).toBe(
      "Amazon Bedrock"
    );
    expect(via({ CLAUDE_CODE_USE_VERTEX: "true" })).toBe("Google Vertex AI");
    expect(via({ CLAUDE_CODE_USE_BEDROCK: "0" })).toBeNull();
    expect(via({ ANTHROPIC_API_KEY: "key-0123456789" })).toBe(
      "Anthropic's API"
    );
    expect(
      via({
        ANTHROPIC_BASE_URL: "https://api.anthropic.com",
        ANTHROPIC_API_KEY: "k",
      })
    ).toBe("Anthropic's API");
    // A plan's own long-lived token is still the plan.
    expect(via({ CLAUDE_CODE_OAUTH_TOKEN: "plan-token-0123" })).toBeNull();
    // Never a URL's password or path.
    expect(
      via({ ANTHROPIC_BASE_URL: "https://me:pw@gw.example:8443/v1" })
    ).toBe("gw.example:8443");
  });

  test("a settings file that isn't one gives no connection", () => {
    for (const file of [null, "text", [], { env: "x" }, { env: { A: 1 } }]) {
      expect(connectionOf({}, file)).toEqual({
        env: {},
        settings: {},
        secrets: [],
        via: null,
      });
    }
  });
});

test("keys and header values are masked by value, short values aren't", () => {
  const setup = connectionOf({}, settings);
  expect(setup.secrets.toSorted()).toEqual([
    "gw-token-0123456789",
    "hdr-secret-9876",
  ]);
  expect(
    masked("401: token gw-token-0123456789 and hdr-secret-9876 refused", setup)
  ).toBe("401: token [redacted] and [redacted] refused");
});

test("a changed connection has another fingerprint, the same one the same", () => {
  const before = connectionOf({}, settings);
  const after = connectionOf(
    {},
    {
      ...settings,
      env: { ...settings.env, ANTHROPIC_AUTH_TOKEN: "gw-token-rotated-42" },
    }
  );
  expect(fingerprintOf(before)).toBe(fingerprintOf(connectionOf({}, settings)));
  expect(fingerprintOf(after)).not.toBe(fingerprintOf(before));
  expect(fingerprintOf(before)).not.toContain("gw-token");
});

test("reads the connection out of a login shell's output, after whatever its startup printed", () => {
  const output = `Welcome back!\n__NGB_EXPORTS__${[
    "HOME=/Users/sam",
    "ANTHROPIC_API_KEY=key=with=equals",
    "GH_TOKEN=not-for-claude",
    "AWS_PROFILE=work",
    "",
  ].join("\0")}`;
  expect(exportsIn(output)).toEqual({
    ANTHROPIC_API_KEY: "key=with=equals",
    AWS_PROFILE: "work",
  });
  expect(exportsIn("zsh: exec fish")).toBeNull();
});
