import { describe, expect, test } from "bun:test";
import {
  commandRuleFor,
  plainWords,
  readsOnly,
  ruleAllows,
} from "@/shared/approval-rules";

const allows = (
  match: string,
  detail: string,
  scope: string | null = null,
  ruleScope: string | null = null
) =>
  ruleAllows(
    { tool: "run_command", match, scope: ruleScope },
    { tool: "run_command", detail, scope }
  );

describe("plainWords", () => {
  test("splits plain words and keeps harmless quotes", () => {
    expect(
      plainWords(`git commit -m "Add greeting" --author='Sam <s@x.dev>'`)
    ).toEqual([
      "git",
      "commit",
      "-m",
      "Add greeting",
      "--author=Sam <s@x.dev>",
    ]);
  });

  test("keeps git revisions like HEAD~1 and HEAD^", () => {
    expect(plainWords("git diff HEAD~1 HEAD^")).toEqual([
      "git",
      "diff",
      "HEAD~1",
      "HEAD^",
    ]);
  });

  test("rejects anything zsh would expand or chain", () => {
    for (const command of [
      "git status && rm -rf ~",
      "git log | sh",
      "git status; rm x",
      "git log `rm x`",
      "git log $(rm x)",
      "git status > /etc/hosts",
      "git status\nrm x",
      // The reviewer's bypasses: glob qualifiers, process substitution, parameter flags.
      "git log /*(e:'touch PWN':)",
      "git diff =(touch PWN)",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal ${…} is the zsh expansion under test.
      "git log ${(e):-x}",
      'git log "$HOME"',
      "ls ~",
      "git log --format=~/x",
      "ls *.ts",
      "ls {a,b}",
      "cat 'unterminated",
    ]) {
      expect(plainWords(command)).toBeNull();
    }
  });
});

describe("commandRuleFor", () => {
  test("generalizes to the program, or program and subcommand", () => {
    expect(commandRuleFor("ls -la src")).toBe("ls");
    expect(commandRuleFor("git commit -m 'Add greeting'")).toBe("git commit");
    expect(commandRuleFor("npm test")).toBe("npm test");
  });

  test("never generalizes interpreters, path programs, or code-running subcommands", () => {
    for (const command of [
      "python3 -c 'print(1)'",
      "node -e 'x'",
      "./build.sh",
      "scripts/deploy",
      "find . -name x",
      "env FOO=1 npm test",
      "git -c core.pager=less log",
      "git config alias.x status",
      "npm exec cowsay",
      "npx prettier .",
      "git",
    ]) {
      expect(commandRuleFor(command)).toBeUndefined();
    }
  });
});

describe("readsOnly", () => {
  test("looking at the repo runs without asking", () => {
    for (const command of [
      "git status --short",
      "git branch --show-current",
      "git branch",
      "git rev-parse --short HEAD",
      "git log --oneline -5",
      "git diff HEAD~1..HEAD -- src/math.js",
      "git show HEAD:src/math.js",
      "pwd",
    ]) {
      expect(readsOnly(command)).toBe(true);
    }
  });

  test("anything that writes, runs, or reads outside the repo still asks", () => {
    for (const command of [
      "git branch new-feature",
      "git branch -D main",
      "git diff --output=notes.txt",
      "git diff --outp=notes.txt",
      "git diff --no-index a b",
      "git diff --ext HEAD",
      "git diff /etc/hosts /dev/null",
      "git diff ../secrets.txt x",
      "git -C /tmp log",
      "git log | sh",
      "git status && rm -rf src",
      "git commit -m x",
      "pwd -P x",
    ]) {
      expect(readsOnly(command)).toBe(false);
    }
  });
});

describe("ruleAllows", () => {
  test("a rule covers the same program and subcommand with any plain arguments", () => {
    expect(allows("git commit", "git commit -m 'Add divide'")).toBe(true);
    expect(allows("ls", "ls -la src")).toBe(true);
    expect(allows("git commit", "git push origin main")).toBe(false);
    expect(allows("ls", "lsof -i")).toBe(false);
  });

  test("a rule never covers expansions or chains", () => {
    expect(allows("git log", "git log /*(e:'touch PWN':)")).toBe(false);
    expect(allows("git status", "git status && rm -rf ~")).toBe(false);
    expect(allows("ls", "ls; rm x")).toBe(false);
  });

  test("rules stay inside the scope they were saved for", () => {
    expect(allows("npm test", "npm test", "project-a", "project-a")).toBe(true);
    expect(allows("npm test", "npm test", "project-b", "project-a")).toBe(
      false
    );
    expect(allows("npm test", "npm test", null, "project-a")).toBe(false);
  });
});
