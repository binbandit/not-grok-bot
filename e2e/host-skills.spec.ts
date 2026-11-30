import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import { send } from "./project-helpers";

const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
const SKILL_LINE =
  "- release-notes: Write release notes from the pull requests merged since the last tag.";

type Message = { role: string; content?: unknown };
const textOf = (message: Message | undefined) =>
  typeof message?.content === "string"
    ? message.content
    : JSON.stringify(message?.content ?? "");
const systemOf = (messages: Message[] = []) =>
  textOf(messages.find((message) => message.role === "system"));

/** A home folder of agent tools' skills, standing in for this Mac's, so the human's own never show up. */
function skillsHome() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ngb-skills-home-")));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  put(
    ".claude/skills/release-notes/SKILL.md",
    "---\nname: release-notes\ndescription: >-\n  Write release notes from the pull requests\n  merged since the last tag.\nmetadata:\n  version: 1\n---\n# Release notes\n\nFollow references/style.md, then give each change a line.\n"
  );
  put(
    ".claude/skills/release-notes/references/style.md",
    "Short lines. Plain words."
  );
  put(
    ".agents/skills/changelog-check/SKILL.md",
    "---\nname: changelog-check\ndescription: Check a changelog entry reads well before a release.\n---\nRead it aloud.\n"
  );
  // A Claude Code plugin's skill, found through Claude Code's list of installed plugins.
  const plugin = join(home, ".claude/plugins/cache/team-tools/docs/1.2.0");
  put(
    ".claude/plugins/installed_plugins.json",
    JSON.stringify({
      version: 2,
      plugins: { "docs@team-tools": [{ scope: "user", installPath: plugin }] },
    })
  );
  put(
    ".claude/plugins/cache/team-tools/docs/1.2.0/skills/api-docs/SKILL.md",
    "---\nname: api-docs\ndescription: Write and update API reference pages from the source, with an example for every endpoint and a note on each breaking change since the last release.\n---\nStart from the routes.\n"
  );
  put(
    ".codex/skills/half-done/SKILL.md",
    "---\nname: half-done\n---\nNo description yet.\n"
  );
  put("secret.txt", "Not for bots.");
  return home;
}

test("skills on this Mac stay off until turned on, then bots read them and nothing outside their folder", async () => {
  const home = skillsHome();
  const { page, gateway, close } = await launchApp({
    env: { NGB_SKILLS_HOME: home },
  });
  try {
    await onboard(page, gateway.url);
    expect(systemOf(gateway.requests.at(-1))).not.toContain("release-notes");

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Skills" }).click();
    const found = page.getByTestId("host-skill");
    await expect(found).toHaveCount(3);
    await expect(found.first()).toContainText("release-notes");
    await expect(found.first()).toContainText("~/.claude/skills/release-notes");
    await expect(page.getByTestId("skipped-host-skill")).toContainText(
      "~/.codex/skills/half-done"
    );
    await expect(page.getByTestId("skipped-host-skill")).toContainText(
      "Its SKILL.md has no description."
    );
    const toggle = page.getByRole("switch", { name: "release-notes" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    if (SCREENSHOTS) {
      const save = async (colorScheme: "light" | "dark") => {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(300);
        await page.screenshot({
          path: join(SCREENSHOTS, `host-skills-${colorScheme}.png`),
        });
      };
      await save("light");
      await save("dark");
      await page.emulateMedia({ colorScheme: null });
    }
    await page.keyboard.press("Escape");

    const before = gateway.requests.length;
    await send(page, "Use the release notes skill");
    await expect(
      page.getByTestId("timeline").getByText("Read the skill.")
    ).toBeVisible();
    const [asked, read] = gateway.requests.slice(before);
    // On, it's one line in the prompt; the one left off isn't there at all.
    expect(systemOf(asked)).toContain(SKILL_LINE);
    expect(systemOf(asked)).not.toContain("changelog-check");
    expect(systemOf(asked)).not.toContain("api-docs");
    const [body, reference, outside] = (read ?? [])
      .filter((message) => message.role === "tool")
      .map(textOf);
    expect(body).toContain(
      `lives in ${join(home, ".claude/skills/release-notes")}`
    );
    expect(body).toContain(
      "Follow references/style.md, then give each change a line."
    );
    expect(reference).toContain("Short lines. Plain words.");
    expect(outside).toContain("../../secret.txt isn't in the skill's folder.");
    expect(JSON.stringify(read)).not.toContain("Not for bots.");

    // Use all turns on the rest at once, and the same row turns them all off.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Skills" }).click();
    await page.getByRole("button", { name: "Use all" }).click();
    await expect(page.getByRole("switch", { checked: true })).toHaveCount(3);
    await page.getByRole("button", { name: "Turn all off" }).click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  } finally {
    await close();
    rmSync(home, { recursive: true, force: true });
  }
});
