import { expect, test } from "bun:test";
import {
  forKeeping,
  maskSecrets,
  redact,
  rememberSecrets,
  secretMasker,
} from "@/redact";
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

// Values a shell exports, built from parts like the fixtures above.
const SHELL_TOKEN = ["shell", "token", "Zq81xw"].join("-");
const DB_PASSWORD = ["pw", "Tq5r", "9k2"].join("-");
const SECRETS = [
  { name: "API_TOKEN", value: SHELL_TOKEN },
  { name: "PGPASSWORD", value: DB_PASSWORD },
];

test("known secrets are masked by value, whatever is around them", () => {
  expect(
    maskSecrets(
      `token ${SHELL_TOKEN}, then ${DB_PASSWORD}${SHELL_TOKEN}`,
      SECRETS
    )
  ).toBe(
    "token {{secret:API_TOKEN}}, then {{secret:PGPASSWORD}}{{secret:API_TOKEN}}"
  );
  // A longer value that holds a shorter one is masked whole.
  expect(
    maskSecrets(`${SHELL_TOKEN}-extra`, [
      ...SECRETS,
      { name: "LONG", value: `${SHELL_TOKEN}-extra` },
    ])
  ).toBe("{{secret:LONG}}");
});

test("redact masks the remembered secrets too, and their placeholders still read", () => {
  rememberSecrets(SECRETS);
  try {
    expect(redact(`psql "password=${DB_PASSWORD}" -c '${SHELL_TOKEN}'`)).toBe(
      `psql "password=[redacted]" -c '{{secret:API_TOKEN}}'`
    );
  } finally {
    rememberSecrets([]);
  }
  expect(redact(SHELL_TOKEN)).toBe(SHELL_TOKEN);
});

test("a secret split between two pieces of output is still masked, and nothing of it shows early", () => {
  const masker = secretMasker(SECRETS);
  const half = SHELL_TOKEN.length / 2;
  const shown = [
    masker.push(`ok ${SHELL_TOKEN.slice(0, half)}`),
    masker.push(`${SHELL_TOKEN.slice(half)} done\n`),
  ];
  expect(shown).toEqual(["ok ", "{{secret:API_TOKEN}} done\n"]);
  expect(masker.held()).toBe("");
  // Text that only looks like a secret's start is held back, then shown once it isn't one.
  expect(masker.push("shell")).toBe("");
  expect(masker.held()).toBe("shell");
  expect(masker.push("y")).toBe("shelly");
});
