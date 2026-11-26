import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspace } from "@/computer/workspace";
import { createDrafts } from "@/mods/drafts";

let scratch: string;
let home: string;
let drafts: ReturnType<typeof createDrafts>;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "ngb-drafts-"));
  home = join(scratch, "home");
  mkdirSync(join(home, "mods", "dice"), { recursive: true });
  writeFileSync(join(home, "mods", "dice", "main.js"), "roll(6)\n");
  writeFileSync(join(home, "theme.css"), "/* mine */\n");
  drafts = createDrafts({ home, dir: join(scratch, "drafts") });
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const live = (path: string) => readFileSync(join(home, path), "utf8");
const textOf = async (
  files: ReturnType<typeof drafts.view>,
  path: string
): Promise<string | null> => {
  const file = await files.read(path);
  return file.kind === "text" ? file.text : null;
};

describe("the Modder's files", () => {
  test("a write to a mod is a draft the bot reads back; the live file is untouched", async () => {
    const files = drafts.view(createWorkspace(home));
    const saved = await files.write("mods/dice/main.js", "roll(20)\n");
    expect(saved).toMatchObject({
      path: join(home, "mods", "dice", "main.js"),
      draft: true,
    });
    expect(live("mods/dice/main.js")).toBe("roll(6)\n");
    expect(await textOf(files, "mods/dice/main.js")).toBe("roll(20)\n");
  });

  test("an edit starts the draft from the live file, and the next edit builds on it", async () => {
    const files = drafts.view(createWorkspace(home));
    await files.edit("mods/dice/main.js", "6", "8");
    const second = await files.edit("mods/dice/main.js", "roll", "toss");
    expect(second.ok).toBe(true);
    expect(await textOf(files, "mods/dice/main.js")).toBe("toss(8)\n");
    expect(live("mods/dice/main.js")).toBe("roll(6)\n");
  });

  test("a new mod shows in listings while it's only a draft", async () => {
    const files = drafts.view(createWorkspace(home));
    await files.write("mods/bell/main.js", "ring()\n");
    expect(existsSync(join(home, "mods", "bell"))).toBe(false);
    expect((await files.list("mods")).map((entry) => entry.name)).toEqual([
      "bell",
      "dice",
    ]);
    expect((await files.list("mods/bell")).map((entry) => entry.name)).toEqual([
      "main.js",
    ]);
  });

  test("theme.css is a draft too, however it's spelled", async () => {
    const files = drafts.view(createWorkspace(home));
    expect((await files.write("Theme.CSS", "body {}\n")).draft).toBe(true);
    expect((await files.write("MODS/dice/main.js", "x\n")).draft).toBe(true);
    expect(live("theme.css")).toBe("/* mine */\n");
    expect(live("mods/dice/main.js")).toBe("roll(6)\n");
  });

  test("a link into mods/ leads to a draft, not to the mod", async () => {
    symlinkSync(join(home, "mods", "dice"), join(home, "shortcut"));
    const files = drafts.view(createWorkspace(home));
    expect((await files.write("shortcut/main.js", "x\n")).draft).toBe(true);
    expect(live("mods/dice/main.js")).toBe("roll(6)\n");
    expect((await drafts.read("dice")).files.map((file) => file.key)).toEqual([
      "mods/dice/main.js",
    ]);
  });

  test("a link to a file that isn't there can't be written through", async () => {
    symlinkSync(join(home, "mods", "bell", "main.js"), join(home, "notes.js"));
    const files = drafts.view(createWorkspace(home));
    await expect(files.write("notes.js", "x\n")).rejects.toThrow(
      "links to something that isn't there"
    );
    expect(existsSync(join(home, "mods", "bell"))).toBe(false);
  });

  test("other files in the home folder save as usual", async () => {
    const files = drafts.view(createWorkspace(home));
    expect((await files.write("AGENTS.local.md", "notes\n")).draft).toBe(false);
    expect(live("AGENTS.local.md")).toBe("notes\n");
  });

  test("mods need a folder with a usable name", async () => {
    const files = drafts.view(createWorkspace(home));
    await expect(files.write("mods/stray.js", "x\n")).rejects.toThrow(
      "A mod is a folder"
    );
    await expect(files.write("mods/My Mod/main.js", "x\n")).rejects.toThrow(
      "lowercase letters"
    );
  });
});

describe("other bots' files", () => {
  test("a folder that holds the home folder can't write mods or theme.css", async () => {
    const files = drafts.view(createWorkspace(scratch));
    await expect(files.write("home/mods/dice/main.js", "x\n")).rejects.toThrow(
      "only the Modder changes it"
    );
    await expect(files.write("home/theme.css", "x\n")).rejects.toThrow(
      "only the Modder changes it"
    );
    expect((await files.write("home/notes.txt", "x\n")).draft).toBe(false);
  });

  test("a mod folder linked from a repo is protected in the repo too", async () => {
    const repo = join(scratch, "repo");
    mkdirSync(join(repo, "bell"), { recursive: true });
    symlinkSync(join(repo, "bell"), join(home, "mods", "bell"));
    const files = drafts.view(createWorkspace(repo));
    await expect(files.write("bell/main.js", "x\n")).rejects.toThrow(
      "mods/bell is a mod's code"
    );
    expect((await files.write("README.md", "x\n")).draft).toBe(false);
  });
});

describe("loading a draft", () => {
  test("reads what changed, writes exactly that, and clears the draft", async () => {
    const files = drafts.view(createWorkspace(home));
    await files.write("mods/dice/main.js", "roll(20)\n");
    await files.write("mods/dice/mod.json", '{ "name": "Dice" }\n');
    const draft = await drafts.read("dice");
    expect(draft.files).toEqual([
      {
        path: "main.js",
        key: "mods/dice/main.js",
        text: "roll(20)\n",
        before: "roll(6)\n",
      },
      {
        path: "mod.json",
        key: "mods/dice/mod.json",
        text: '{ "name": "Dice" }\n',
        before: null,
      },
    ]);
    // A save after the card was shown isn't part of what the human approved.
    await files.write("mods/dice/main.js", "roll(100)\n");
    await drafts.promote(draft);
    expect(live("mods/dice/main.js")).toBe("roll(20)\n");
    expect(live("mods/dice/mod.json")).toBe('{ "name": "Dice" }\n');
    expect((await drafts.read("dice")).files.map((file) => file.text)).toEqual([
      "roll(100)\n",
    ]);
  });

  test("a draft that matches what's live is nothing to load", async () => {
    const files = drafts.view(createWorkspace(home));
    await files.write("mods/dice/main.js", "roll(6)\n");
    expect((await drafts.read("dice")).files).toEqual([]);
    expect(await textOf(files, "mods/dice/main.js")).toBe("roll(6)\n");
  });

  test("discarding drops the draft and the bot sees the live file again", async () => {
    const files = drafts.view(createWorkspace(home));
    await files.write("theme.css", "body { color: red }\n");
    await drafts.discard(await drafts.read("theme.css"));
    expect(await textOf(files, "theme.css")).toBe("/* mine */\n");
    expect((await drafts.read("theme.css")).files).toEqual([]);
  });
});
