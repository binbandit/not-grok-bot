// "Always allow" saves a rule like `git` for run_command. A rule only covers a
// single simple command, so `git status && rm -rf ~` never rides on a `git` rule.

const SHELL_CONTROL = /[;&|`<>\n]|\$\(/u;
const WHITESPACE = /\s+/u;
const PROGRAM = /^[\w./-]+$/u;

/** What "Always allow" would save for a command: its program name, when it is safe to generalize. */
export function commandRuleFor(command: string): string | undefined {
  const trimmed = command.trim();
  if (SHELL_CONTROL.test(trimmed)) {
    return;
  }
  const [program] = trimmed.split(WHITESPACE);
  return program && PROGRAM.test(program) ? program : undefined;
}

export function ruleAllows(
  rule: { tool: string; match: string },
  tool: string,
  detail: string
): boolean {
  if (rule.tool !== tool) {
    return false;
  }
  const trimmed = detail.trim();
  if (tool !== "run_command") {
    return rule.match === trimmed;
  }
  return (
    !SHELL_CONTROL.test(trimmed) &&
    (trimmed === rule.match || trimmed.startsWith(`${rule.match} `))
  );
}
