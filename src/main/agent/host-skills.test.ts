import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createHostSkills,
  fileInside,
  findHostSkills,
  parseSkill,
  readHostSkill,
  turnedOn,
} from "./host-skills";

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ngb-host-skills-")));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
};
const skill = (name: string, description: string, body = "Steps.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

test("frontmatter in the shapes real skills use", () => {
  expect(
    parseSkill(
      '\uFEFF---\r\nname: "imagegen"\r\ndescription: "Make \\"images\\" \\u00e9 fast"\r\n---\r\n# Body\r\n'
    )
  ).toEqual({
    name: "imagegen",
    description: 'Make "images" \u00e9 fast',
    body: "# Body",
  });
  expect(
    parseSkill(
      "---\nname: caveman\ndescription: >-\n  Talk short.\n  Very short.\nmetadata:\n  version: 2\n  tags: [a, b]\nlicense: MIT\n---\nBody"
    )
  ).toMatchObject({ name: "caveman", description: "Talk short. Very short." });
  expect(
    parseSkill("---\ndescription: |\n  Line one\n  Line two\n---\n")
  ).toEqual({ description: "Line one Line two", body: "" });
  expect(
    parseSkill(
      "---\nname: notes # a comment\ndescription: Use it when: notes\n  go on here\n---\n"
    )
  ).toMatchObject({
    name: "notes",
    description: "Use it when: notes go on here",
  });
  expect(
    parseSkill("---\nname: 'it''s'\ndescription: 'x'\n---\n")
  ).toMatchObject({
    name: "it's",
  });
});

test("a SKILL.md that can't be used says why", () => {
  expect(parseSkill("# Just Markdown")).toEqual({
    error: "Its SKILL.md doesn't start with frontmatter (---).",
  });
  expect(parseSkill("---\nname: x\ndescription: y\n")).toEqual({
    error: "Its frontmatter never ends (no closing ---).",
  });
  expect(parseSkill("---\nname: x\n---\nBody")).toEqual({
    error: "Its SKILL.md has no description.",
  });
  expect(parseSkill('---\ndescription: "never closes\n---\n')).toEqual({
    error: "Its description isn't plain text.",
  });
  expect(parseSkill("---\ndescription:\n  - a list\n---\n")).toEqual({
    error: "Its description isn't plain text.",
  });
  expect(parseSkill("---\ndescription:\n---\n")).toEqual({
    error: "Its description is empty.",
  });
});

test("finds skills where agent tools keep them, once each, in a stable order", async () => {
  put(".claude/skills/review/SKILL.md", skill("review", "Review a diff."));
  // Linked into another tool's folder: the same skill, listed where it's found first.
  mkdirSync(join(home, ".agents/skills"), { recursive: true });
  symlinkSync(
    join(home, ".claude/skills/review"),
    join(home, ".agents/skills/review")
  );
  put(
    ".agents/skills/zeta/SKILL.md",
    "---\ndescription: No name, so the folder's.\n---\n"
  );
  put(".codex/skills/broken/SKILL.md", "---\nname: broken\n---\n");
  put(".codex/skills/notes/README.md", "Not a skill: no SKILL.md.");
  put(".codex/skills/.system/hidden/SKILL.md", skill("hidden", "Codex's own."));
  // A different skill under a name already found adds nothing.
  put(".cursor/skills/review/SKILL.md", skill("Review", "Another review."));
  const plugin = join(home, ".claude/plugins/cache/market/tools/1.0.0");
  put(
    ".claude/plugins/cache/market/tools/1.0.0/skills/lint/SKILL.md",
    skill("lint", "Lint it.")
  );
  put(
    ".claude/plugins/installed_plugins.json",
    JSON.stringify({
      version: 2,
      plugins: {
        "tools@market": [{ scope: "user", installPath: plugin }],
        "odd@market": { nothing: true },
      },
    })
  );

  const scan = await findHostSkills(home);
  expect(scan.skills.map(({ name, path }) => [name, path])).toEqual([
    ["review", "~/.claude/skills/review"],
    ["zeta", "~/.agents/skills/zeta"],
    ["lint", "~/.claude/plugins/cache/market/tools/1.0.0/skills/lint"],
  ]);
  expect(scan.skipped).toEqual([
    {
      path: "~/.codex/skills/broken",
      reason: "Its SKILL.md has no description.",
    },
  ]);
  expect(turnedOn(scan.skills, ["LINT"]).map(({ name }) => name)).toEqual([
    "lint",
  ]);
});

test("read_skill opens files only inside the skill's own folder", async () => {
  // Skills are often links to a folder elsewhere; that's still their folder.
  put(
    "shared/pdf/SKILL.md",
    skill("pdf", "Fill PDFs.", "See references/forms.md.")
  );
  put("shared/pdf/references/forms.md", "How forms work.");
  put("secret.txt", "not yours");
  symlinkSync(
    join(home, "secret.txt"),
    join(home, "shared/pdf/references/out.md")
  );
  mkdirSync(join(home, ".claude/skills"), { recursive: true });
  symlinkSync(join(home, "shared/pdf"), join(home, ".claude/skills/pdf"));
  const [pdf] = (await findHostSkills(home)).skills;
  if (!pdf) {
    throw new Error("pdf wasn't found");
  }

  expect(await readHostSkill(pdf)).toBe(
    `[pdf lives in ${join(home, "shared/pdf")}. Open a file it mentions with read_skill and its path in file (such as references/guide.md), and run its scripts with run_command.]\n\nSee references/forms.md.`
  );
  expect(await readHostSkill(pdf, "references/forms.md")).toBe(
    "How forms work."
  );
  expect(await readHostSkill(pdf, "references/out.md")).toBe(
    "references/out.md links outside the skill's folder."
  );
  const outside = [
    "../../secret.txt",
    join(home, "secret.txt"),
    "~/secret.txt",
  ];
  const refused = await Promise.all(
    outside.map((path) => readHostSkill(pdf, path))
  );
  expect(refused).toEqual(
    outside.map(
      (path) =>
        `${path} isn't in the skill's folder. Give a path inside it, such as references/guide.md.`
    )
  );
  expect(await readHostSkill(pdf, "references")).toBe(
    "references is a folder, not a file."
  );
  expect(await fileInside(pdf.dir, "missing.md")).toEqual({
    error: "There's no missing.md in the skill's folder.",
  });
});

test("turns share a fresh scan; Settings looks again and reads only what changed", async () => {
  let now = 0;
  const skills = createHostSkills(home, () => now);
  put(".claude/skills/one/SKILL.md", skill("one", "First."));
  const first = skills.current();
  expect(skills.current()).toBe(first);
  expect((await first).skills.map(({ name }) => name)).toEqual(["one"]);

  put(".claude/skills/two/SKILL.md", skill("two", "Second."));
  expect((await skills.current()).skills).toHaveLength(1);
  expect((await skills.rescan()).skills.map(({ name }) => name)).toEqual([
    "one",
    "two",
  ]);

  now += 60_000;
  put(".claude/skills/one/SKILL.md", skill("one", "First, edited at last."));
  expect((await skills.current()).skills[0]?.description).toBe(
    "First, edited at last."
  );
});
