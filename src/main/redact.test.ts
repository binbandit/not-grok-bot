import { expect, test } from "bun:test";
import { forKeeping, redact } from "@/redact";
import type { ApprovalItem } from "@/shared/types";

// Built from parts, so the fixtures never look like real credentials to a scanner.
const GITHUB_TOKEN = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join(
  ""
);

test("credentials in commands are masked, and the command still reads", () => {
  const cases: [string, string][] = [
    [
      `curl -H "Authorization: Bearer ${GITHUB_TOKEN}" https://api.github.com/user`,
      `curl -H "Authorization: Bearer [redacted]" https://api.github.com/user`,
    ],
    [
      `GITHUB_TOKEN=${GITHUB_TOKEN} gh pr create`,
      "GITHUB_TOKEN=[redacted] gh pr create",
    ],
    [
      "git clone https://sam:hunter2@git.example.com/app.git",
      "git clone https://sam:[redacted]@git.example.com/app.git",
    ],
    [
      "curl 'https://bucket.s3.amazonaws.com/a.zip?X-Amz-Signature=abc123&X-Amz-Date=1'",
      "curl 'https://bucket.s3.amazonaws.com/a.zip?X-Amz-Signature=[redacted]&X-Amz-Date=1'",
    ],
    [
      "az storage blob download --url 'https://x.blob.core.windows.net/c/f?sv=1&sig=Zm9v'",
      "az storage blob download --url 'https://x.blob.core.windows.net/c/f?sv=1&sig=[redacted]'",
    ],
    ["mysql --password hunter2 app", "mysql --password [redacted] app"],
    [
      "curl -u sam:hunter2 -H 'Authorization: Basic c2FtOmh1bnRlcjI='",
      "curl -u sam:hunter2 -H 'Authorization: Basic [redacted]'",
    ],
  ];
  for (const [command, shown] of cases) {
    expect(redact(command)).toBe(shown);
  }
});

test("everyday commands stay as they are", () => {
  for (const command of [
    "git commit -m 'Fix the token parser'",
    "npm test -- --grep 'password reset'",
    "ls -la ~/Projects/key-value-store",
  ]) {
    expect(redact(command)).toBe(command);
  }
});

test("an approval is kept exact only while the human decides", () => {
  const approval: ApprovalItem = {
    id: "a",
    conversationId: "c",
    createdAt: 0,
    kind: "approval",
    botId: "qa",
    tool: "run_command",
    title: "run a command",
    detail: `GITHUB_TOKEN=${GITHUB_TOKEN} gh api user`,
    status: "pending",
  };
  expect(forKeeping(approval)).toBe(approval);
  for (const status of ["allowed", "denied", "expired"] as const) {
    expect(forKeeping({ ...approval, status })).toMatchObject({
      status,
      detail: "GITHUB_TOKEN=[redacted] gh api user",
    });
  }
});
