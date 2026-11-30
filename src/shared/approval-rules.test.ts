import { describe, expect, test } from "bun:test";
import {
  commandRuleFor,
  plainWords,
  printsEnvironment,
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

  test("a gh rule covers one action, so allowing a review never allows a merge", () => {
    expect(commandRuleFor("gh pr review 12 --comment -b 'Looks good'")).toBe(
      "gh pr review"
    );
    expect(commandRuleFor("gh issue edit 7 --add-label bug")).toBe(
      "gh issue edit"
    );
    expect(commandRuleFor("gh status")).toBe("gh status");
    expect(allows("gh pr review", "gh pr merge 12 --squash")).toBe(false);
    for (const command of [
      "gh pr",
      "gh pr --help",
      "gh api -X DELETE repos/o/r",
      "gh alias set co 'pr checkout'",
      "gh extension install x/y",
      "gh config set pager less",
      "gh auth token",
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

  test("reading pull requests, checks, runs and issues with gh runs without asking", () => {
    for (const command of [
      "gh pr list --state open --json number,title,headRefOid",
      "gh pr view 12 --comments",
      "gh pr diff 12 --name-only",
      "gh pr checks 12",
      "gh run list --branch main --limit 5",
      "gh run view 9912 --log-failed",
      "gh issue list --label bug -R octo/app",
      "gh issue view 7 --json title,body --jq '.title'",
      "gh label list",
    ]) {
      expect(readsOnly(command)).toBe(true);
    }
  });

  test("gh that writes, opens the browser or runs anything else still asks", () => {
    for (const command of [
      "gh pr review 12 --approve",
      "gh pr comment 12 -b hi",
      "gh pr merge 12",
      "gh pr checkout 12",
      "gh run rerun 9912",
      "gh run download 9912",
      "gh issue edit 7 --add-label bug",
      "gh issue close 7",
      "gh api repos/o/r/pulls",
      "gh pr view 12 --web",
      "gh pr list -w",
      "gh run view 9912 -wv",
      "gh pr list | sh",
      "gh pr view $(rm x)",
      "gh pr",
    ]) {
      expect(readsOnly(command)).toBe(false);
    }
  });

  test("read-only git and lookups of where a program is run without asking", () => {
    for (const command of [
      "git ls-remote origin refs/heads/main refs/heads/ngb/add-pick-9",
      "git ls-remote --heads origin",
      "git remote -v",
      "git rev-list --count HEAD..origin/main",
      "git merge-base HEAD origin/main",
      "git for-each-ref --format='%(refname)' refs/heads",
      "git show-ref --heads",
      "git ls-files src",
      "git ls-tree -r HEAD --name-only",
      "git cat-file -p HEAD:package.json",
      "git describe --tags",
      "git blame src/add.js",
      "git grep -n TODO",
      "which -a node node22 mise fnm nvm",
      "type node",
      "command -v node",
    ]) {
      expect(readsOnly(command)).toBe(true);
    }
    for (const command of [
      "git ls-remote https://example.com/other.git",
      "git ls-remote --upload-pack=./evil.sh origin",
      "git grep -O./evil.sh TODO",
      "git grep -iOvim TODO",
      "git grep --open-files-in-pager=vim TODO",
      "git grep --no-index secret /etc",
      "git blame --contents /etc/hosts README.md",
      "git cat-file --batch",
      "git remote add evil https://example.com/x.git",
      "git ls-files ../other-repo",
      "which",
      "command node -e x",
    ]) {
      expect(readsOnly(command)).toBe(false);
    }
  });

  test("reading the workspace runs without asking; outside it only toolchain folders may be listed", () => {
    const place = {
      inWorkspace: (path: string) =>
        !(path.startsWith("/") || path.split("/").includes("..")),
      inToolFolder: (path: string) => path.startsWith("/opt/homebrew/"),
    };
    for (const command of [
      "cat AGENTS.md src/add.js",
      "head -n 20 src/add.js",
      "tail -40 test.log",
      "wc -l src/add.js",
      "ls",
      "ls -la src",
      "ls /opt/homebrew/opt/node@22/bin",
    ]) {
      expect(readsOnly(command, place)).toBe(true);
    }
    for (const command of [
      "cat /Users/sam/.ssh/id_ed25519",
      "cat ../secrets.txt",
      "ls /Users/sam/Documents",
      "cat /opt/homebrew/etc/secrets.conf",
      "cat",
      "head -n x README.md",
      "ls --hide=x",
      "cat ~/.zshrc",
    ]) {
      expect(readsOnly(command, place)).toBe(false);
    }
    // Without knowing where it runs, nothing that names paths goes through.
    expect(readsOnly("cat README.md")).toBe(false);
    expect(readsOnly("ls")).toBe(false);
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

describe("printsEnvironment", () => {
  const printing = [
    "env",
    "env -0",
    "printenv",
    "printenv GITHUB_TOKEN",
    "set",
    "export",
    "export -p",
    "declare -x",
    "typeset -x",
    "readonly",
    "ps eww",
    "ps -E -p 42",
    "ps -axE",
  ];

  test("commands that print the environment always ask: never looking, never a rule", () => {
    for (const command of printing) {
      expect(printsEnvironment(command)).toBe(true);
      expect(readsOnly(command)).toBe(false);
      expect(commandRuleFor(command)).toBeUndefined();
    }
  });

  test("rules saved before never cover them either", () => {
    expect(allows("ps", "ps aux")).toBe(true);
    expect(allows("ps", "ps eww")).toBe(false);
    expect(allows("printenv", "printenv")).toBe(false);
    expect(allows("export", "export -p")).toBe(false);
  });

  test("ps without the environment, and everyday commands, don't count", () => {
    for (const command of [
      "ps aux",
      "ps -ef",
      "ps -o pid,command",
      "git status",
    ]) {
      expect(printsEnvironment(command)).toBe(false);
    }
    expect(commandRuleFor("ps aux")).toBe("ps");
  });

  test("zsh's precommand modifiers never become a rule for whatever follows", () => {
    expect(commandRuleFor("noglob ls")).toBeUndefined();
    expect(commandRuleFor("nocorrect ls")).toBeUndefined();
  });
});
