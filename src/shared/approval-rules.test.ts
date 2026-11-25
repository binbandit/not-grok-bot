import { describe, expect, test } from "bun:test";
import { commandRuleFor, ruleAllows } from "@/shared/approval-rules";

const gitRule = { tool: "run_command", match: "git" };

describe("command approval rules", () => {
  test("Always allow saves the program name for simple commands only", () => {
    expect(commandRuleFor("git status --short")).toBe("git");
    expect(commandRuleFor("  ls -la ")).toBe("ls");
    expect(commandRuleFor("git status && rm -rf ~")).toBeUndefined();
    expect(commandRuleFor("cat a | sh")).toBeUndefined();
    expect(commandRuleFor("echo $(whoami)")).toBeUndefined();
  });

  test("a rule covers the program and its arguments", () => {
    expect(ruleAllows(gitRule, "run_command", "git")).toBe(true);
    expect(ruleAllows(gitRule, "run_command", "git log -5")).toBe(true);
    expect(ruleAllows(gitRule, "run_command", "gitk")).toBe(false);
  });

  test("a rule never covers chained, piped or substituted commands", () => {
    for (const command of [
      "git status; rm -rf ~",
      "git log | sh",
      "git `rm x`",
      "git $(rm x)",
      "git status > /etc/hosts",
      "git status\nrm x",
    ]) {
      expect(ruleAllows(gitRule, "run_command", command)).toBe(false);
    }
  });

  test("rules only apply to their own tool", () => {
    expect(ruleAllows(gitRule, "other_tool", "git")).toBe(false);
  });
});
