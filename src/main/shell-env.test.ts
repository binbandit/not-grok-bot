import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandEnvOf, envIn, readLoginShell, secretsIn } from "@/shell-env";

const START = "__NGB_ENV__";
const END = "__NGB_ENV_END__";

test("reads the environment out of a shell's output, whatever its startup printed around it", () => {
  const vars = ["HOME=/Users/sam", "GREETING=a=b\nc", ""].join("\0");
  expect(envIn(`Welcome back!\n${START}${vars}${END}bye=1\n`)).toEqual({
    HOME: "/Users/sam",
    GREETING: "a=b\nc",
  });
  expect(envIn("zsh: exec fish")).toBeNull();
  // Cut off partway (a timeout), so not to be trusted.
  expect(envIn(`${START}HOME=/Users/sam\0`)).toBeNull();
});

test("commands get the app's environment with the shell's on top, without its session", () => {
  expect(
    commandEnvOf(
      {
        PATH: "/usr/bin",
        NGB_DATA_DIR: "/data",
        PWD: "/app",
        EMPTY: undefined,
      },
      {
        PATH: "/opt/homebrew/bin:/usr/bin",
        GH_TOKEN: "x",
        SHLVL: "2",
        _: "/usr/bin/env",
      }
    )
  ).toEqual({
    PATH: "/opt/homebrew/bin:/usr/bin",
    NGB_DATA_DIR: "/data",
    GH_TOKEN: "x",
  });
});

test("secrets are the values of variables named for one, and values that are one by their look", () => {
  const token = ["gh", "token", "8Kq2"].join("-");
  const env = {
    GITHUB_TOKEN: token,
    // The same value under another name is masked as the first, alphabetically.
    GH_TOKEN: token,
    PGPASSWORD: "hunter2-but-longer",
    OPENAI_API_KEY: "short",
    DATABASE_URL: "postgres://app:s3cret-pw@db.internal/app",
    HOME: "/Users/sam",
    EDITOR: "nvim",
    LANG: "en_US.UTF-8",
  };
  expect(secretsIn(env)).toEqual([
    { name: "DATABASE_URL", value: env.DATABASE_URL },
    { name: "GH_TOKEN", value: token },
    { name: "PGPASSWORD", value: env.PGPASSWORD },
  ]);
});

const folder = mkdtempSync(join(tmpdir(), "ngb-shell-env-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A stand-in login shell: `script` runs first, then the command it was given, as sh. */
function standIn(name: string, script: string) {
  const path = join(folder, name);
  writeFileSync(
    path,
    `#!/bin/sh\nfor arg; do command="$arg"; done\n${script}\nexec /bin/sh -c "$command"\n`,
    { mode: 0o755 }
  );
  return path;
}

test("reads the human's login shell, interactive or, if that hands off elsewhere, as a plain login", async () => {
  const chatty = standIn(
    "chatty",
    'echo "Welcome back!"\nexport GREETING="hello there"'
  );
  expect(await readLoginShell(chatty)).toMatchObject({
    GREETING: "hello there",
  });
  // `exec fish` in .zshrc: the interactive start never runs the command.
  const handsOff = standIn(
    "hands-off",
    'case " $* " in *" -i "*) exit 0;; esac\nexport GREETING="from the login"'
  );
  expect(await readLoginShell(handsOff)).toMatchObject({
    GREETING: "from the login",
  });
});

test("something a shell's startup leaves running doesn't hold up the read", async () => {
  const lingering = standIn("lingering", "sleep 5 &\nexport GREETING=hi");
  const broken = standIn("broken", "sleep 5 &\nexit 1");
  const started = Date.now();
  expect(await readLoginShell(lingering)).toMatchObject({ GREETING: "hi" });
  expect(await readLoginShell(broken)).toBeNull();
  expect(await readLoginShell(join(folder, "missing"))).toBeNull();
  expect(Date.now() - started).toBeLessThan(3000);
});
