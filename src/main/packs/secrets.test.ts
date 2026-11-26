import { expect, test } from "bun:test";
import {
  fillPlaceholders,
  nameLooksSecret,
  REMOVED,
  scrubConnector,
  scrubText,
  valueLooksSecret,
} from "@/packs/secrets";

// Built from parts, so the fixtures never look like real credentials to a scanner.
const GITHUB_TOKEN = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join(
  ""
);
const OPENAI_KEY = ["sk", "-proj-", "4fJ9xK2mQ8vR7tY1wZ3nB6cD"].join("");

test("names that hold secrets, and ones that don't", () => {
  for (const name of [
    "OPENAI_API_KEY",
    "GITHUB_PERSONAL_ACCESS_TOKEN",
    "Authorization",
    "X-Api-Key",
    "apiKey",
    "--token",
    "DB_PASSWORD",
    "SENTRY_DSN",
  ]) {
    expect(nameLooksSecret(name)).toBe(true);
  }
  for (const name of ["KEYBOARD", "LOG_LEVEL", "Accept", "--verbose", "PATH"]) {
    expect(nameLooksSecret(name)).toBe(false);
  }
});

test("values that look like tokens, and ones that don't", () => {
  expect(valueLooksSecret(GITHUB_TOKEN)).toBe(true);
  expect(valueLooksSecret(OPENAI_KEY)).toBe(true);
  expect(valueLooksSecret("Zx81Qp0LmN4vB7cR2tY9wE5uI3oA6sDf")).toBe(true);
  for (const value of [
    "info",
    "/usr/local/bin/node",
    "1.2.3",
    "https://api.example.com/v1",
    "@modelcontextprotocol/server-github",
    "true",
  ]) {
    expect(valueLooksSecret(value)).toBe(false);
  }
});

test("code that only looks a little like a key stays as it is", () => {
  const css = ".sk-loading-spinner-container-outer { color: red }";
  expect(scrubText(css)).toEqual({ text: css, count: 0 });
});

test("free text loses known token shapes and keeps the rest", () => {
  const scrubbed = scrubText(
    `Use ${GITHUB_TOKEN} for GitHub and ${OPENAI_KEY} for OpenAI. Commit 3f2a9c1 is fine.`
  );
  expect(scrubbed.count).toBe(2);
  expect(scrubbed.text).toBe(
    `Use ${REMOVED} for GitHub and ${REMOVED} for OpenAI. Commit 3f2a9c1 is fine.`
  );
});

test("a stdio connector's secret env and arguments become placeholders", () => {
  const { connector, secrets } = scrubConnector({
    id: "c1",
    name: "GitHub",
    description: "",
    kind: "stdio",
    command: "npx",
    args: [
      "-y",
      "server-github",
      "--token",
      GITHUB_TOKEN,
      `--key=${OPENAI_KEY}`,
    ],
    env: { GITHUB_TOKEN, LOG_LEVEL: "info", DEBUG: "1" },
  });
  expect(connector).toEqual({
    name: "GitHub",
    description: "",
    kind: "stdio",
    command: "npx",
    args: [
      "-y",
      "server-github",
      "--token",
      "{{secret:token}}",
      "--key={{secret:key}}",
    ],
    env: {
      GITHUB_TOKEN: "{{secret:GITHUB_TOKEN}}",
      LOG_LEVEL: "info",
      DEBUG: "1",
    },
  });
  expect(secrets).toEqual([
    { id: "token", label: "The --token argument" },
    { id: "key", label: "The --key argument" },
    { id: "GITHUB_TOKEN", label: "GITHUB_TOKEN" },
  ]);
  expect(JSON.stringify(connector)).not.toContain(GITHUB_TOKEN);
});

test("an http connector keeps its auth scheme and loses the token, the URL password and key", () => {
  const { connector, secrets } = scrubConnector({
    id: "c2",
    name: "Linear",
    description: "Issues",
    kind: "http",
    url: "https://me:hunter2@mcp.example.com/sse?workspace=acme&api_key=abc123",
    headers: {
      Authorization: `Bearer ${OPENAI_KEY}`,
      Accept: "text/event-stream",
    },
  });
  expect(connector).toMatchObject({
    url: "https://me:{{secret:password}}@mcp.example.com/sse?workspace=acme&api_key={{secret:api_key}}",
    headers: {
      Authorization: "Bearer {{secret:Authorization}}",
      Accept: "text/event-stream",
    },
  });
  expect(secrets.map((secret) => secret.id)).toEqual([
    "password",
    "api_key",
    "Authorization",
  ]);
  expect(secrets[2]?.label).toBe(
    "The Authorization header (the token after Bearer)"
  );
});

test("placeholders left unfilled stay placeholders, so sharing again still asks for them", () => {
  const { connector, secrets } = scrubConnector({
    id: "c3",
    name: "GitHub",
    description: "",
    kind: "stdio",
    command: "npx",
    args: [],
    env: { GITHUB_TOKEN: "{{secret:GITHUB_TOKEN}}" },
  });
  expect(connector).toMatchObject({
    env: { GITHUB_TOKEN: "{{secret:GITHUB_TOKEN}}" },
  });
  expect(secrets).toEqual([{ id: "GITHUB_TOKEN", label: "GITHUB_TOKEN" }]);
  expect(
    fillPlaceholders("Bearer {{secret:a}} {{secret:b}}", { a: " x1 ", b: "" })
  ).toBe("Bearer x1 {{secret:b}}");
});
