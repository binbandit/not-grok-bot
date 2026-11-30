import { expect, test } from "bun:test";
import {
  buildPack,
  mentions,
  packFileName,
  withRepoPlaceholder,
} from "@/packs/build";
import { PACK_VERSION, parsePack, serializePack } from "@/packs/format";
import type { Installed } from "@/packs/install";
import { planImport, previewOf } from "@/packs/install";
import { readMark } from "@/shared/marks";
import type { Bot, Connector, Routine, Skill } from "@/shared/types";

const GITHUB_TOKEN = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join(
  ""
);

const scout: Bot = {
  id: "b1",
  name: "Deal Scout",
  role: "Tracks prices",
  instructions: "Compare sellers with the Compare sellers skill. Roll dice.",
  mark: { color: "amber", shape: "hexagon" },
  connectorIds: ["c1"],
  createdAt: 1,
  model: { provider: "claude", model: "opus", effort: "high" },
};
const routine: Routine = {
  id: "r1",
  botId: "b1",
  name: "Check prices",
  instructions: "Look at the watch list.",
  cron: "0 9 * * *",
  enabled: true,
  lastRunAt: 5,
  createdAt: 1,
  state: "Last seen: $199",
};
const github: Connector = {
  id: "c1",
  name: "GitHub",
  description: "",
  kind: "stdio",
  command: "npx",
  args: ["-y", "server-github"],
  env: { GITHUB_TOKEN },
};

const compare: Skill = {
  id: "s1",
  name: "Compare sellers",
  description: "How to compare",
  body: "1. Open each seller",
  createdAt: 1,
};

const source = (includeMemories: boolean) => ({
  bots: [
    {
      bot: scout,
      routines: [routine],
      memories: [{ id: "m1", botId: "b1", text: "Likes Sony", createdAt: 1 }],
    },
  ],
  skills: [compare],
  connectors: [
    github,
    { ...github, id: "c2", name: "Unused", env: { OTHER: "x" } },
  ],
  mods: [
    {
      folder: "dice",
      name: "Dice",
      description: "Rolls",
      files: [
        {
          path: "main.js",
          bytes: new TextEncoder().encode("export default () => {}\n"),
        },
        { path: "assets/icon.png", bytes: new Uint8Array([137, 80, 0, 255]) },
      ],
    },
  ],
  includeMemories,
  app: "0.1.0",
  now: new Date("2026-11-26T09:41:00.000Z"),
});

const nothingInstalled: Installed = {
  botNames: [],
  skills: [],
  connectors: [],
  modFolders: [],
  identicalMods: [],
};

test("a pack round-trips through its file, without secrets or what the bot remembers", () => {
  const { pack, leftOut } = buildPack(source(false));
  const file = serializePack(pack);
  expect(file).not.toContain(GITHUB_TOKEN);
  expect(file).not.toContain("Likes Sony");
  expect(file).not.toContain("Last seen");
  expect(file.endsWith("}\n")).toBe(true);
  expect(leftOut).toEqual(["GITHUB_TOKEN of the GitHub connector"]);

  const read = parsePack(file);
  expect(read).toEqual({ ok: true, pack });
  if (!read.ok) {
    return;
  }
  const [bot] = read.pack.bots;
  expect(bot).toEqual({
    name: "Deal Scout",
    role: "Tracks prices",
    instructions: scout.instructions,
    mark: scout.mark,
    model: scout.model,
    routines: [
      {
        name: "Check prices",
        cron: "0 9 * * *",
        instructions: "Look at the watch list.",
        enabled: true,
      },
    ],
    connectors: ["GitHub"],
  });
  // Only the connectors the bot uses go along.
  expect(read.pack.connectors.map((connector) => connector.name)).toEqual([
    "GitHub",
  ]);
  expect(read.pack.connectors[0]).toMatchObject({
    env: { GITHUB_TOKEN: "{{secret:GITHUB_TOKEN}}" },
    secrets: [{ id: "GITHUB_TOKEN", label: "GITHUB_TOKEN" }],
  });
  // Text inline so it diffs; binary as base64.
  expect(read.pack.mods[0]?.files).toEqual([
    { path: "main.js", text: "export default () => {}\n" },
    { path: "assets/icon.png", base64: "iVAA/w==" },
  ]);
});

test("a pack of first looks stays version 1, so apps from before eyes still import it", () => {
  const lookOf = (mark: Bot["mark"]) => {
    const { pack } = buildPack({
      ...source(false),
      bots: [{ bot: { ...scout, mark }, routines: [], memories: [] }],
    });
    return { version: pack.version, mark: pack.bots[0]?.mark };
  };
  expect(lookOf({ color: "amber", shape: "hexagon", eyes: "slanted" })).toEqual(
    { version: 1, mark: { color: "amber", shape: "hexagon" } }
  );
  // Eyes, or a color or shape the first apps don't have, need version 2.
  for (const mark of [
    { color: "amber", shape: "hexagon", eyes: "wink" },
    { color: "navy", shape: "hexagon" },
    { color: "amber", shape: "mochi" },
  ] as const) {
    expect(lookOf(mark)).toEqual({ version: PACK_VERSION, mark });
  }
  const { pack } = buildPack({
    ...source(false),
    bots: [
      {
        bot: {
          ...scout,
          mark: { color: "navy", shape: "mochi", eyes: "wink" },
        },
        routines: [],
        memories: [],
      },
    ],
  });
  expect(parsePack(serializePack(pack))).toEqual({ ok: true, pack });
});

test("a look from a newer app becomes one this app draws, rather than a damaged pack", () => {
  const { pack } = buildPack(source(false));
  const newer = { color: "mint", shape: "rocket", eyes: "laser", glow: true };
  const read = parsePack(
    JSON.stringify({
      ...pack,
      version: PACK_VERSION,
      bots: [{ ...pack.bots[0], mark: newer }],
    })
  );
  expect(read.ok).toBe(true);
  if (read.ok) {
    expect(read.pack.bots[0]?.mark).toEqual(readMark(newer));
  }
});

test("ticking 'Include what it remembers' brings memories and routine notes", () => {
  const { pack } = buildPack(source(true));
  expect(pack.bots[0]?.memories).toEqual(["Likes Sony"]);
  expect(pack.bots[0]?.routines[0]?.notes).toBe("Last seen: $199");
});

test("tokens in instructions are cut out and reported", () => {
  const { pack, leftOut } = buildPack({
    ...source(false),
    bots: [
      {
        bot: { ...scout, instructions: `My token is ${GITHUB_TOKEN}.` },
        routines: [],
        memories: [],
      },
    ],
  });
  expect(pack.bots[0]?.instructions).toBe("My token is [secret removed].");
  expect(leftOut).toContain("A token in Deal Scout's instructions");
});

test("the reader says what's wrong: not JSON, not a pack, too new, damaged", () => {
  const { pack } = buildPack(source(false));
  expect(parsePack("nope")).toEqual({
    ok: false,
    error: "This isn't a bot pack: the file isn't valid JSON.",
  });
  expect(parsePack('{"name":"x"}')).toEqual({
    ok: false,
    error: "This file isn't a Not Grok Bot bot pack.",
  });
  expect(
    parsePack(JSON.stringify({ ...pack, version: PACK_VERSION + 1 }))
  ).toEqual({
    ok: false,
    error: `This pack was made by a newer Not Grok Bot (pack version ${PACK_VERSION + 1}). Update the app to import it.`,
  });
  const damaged = (change: Record<string, unknown>) => {
    const result = parsePack(JSON.stringify({ ...pack, ...change }));
    return result.ok ? "" : result.error;
  };
  expect(
    damaged({ bots: [{ ...pack.bots[0], mark: { color: 7, shape: "drop" } }] })
  ).toStartWith("This pack is damaged: bots[0].mark.color");
  expect(damaged({ bots: [{ ...pack.bots[0], connectors: ["Slack"] }] })).toBe(
    'This pack is damaged: bots[0].connectors uses a connector "Slack" that isn\'t in the pack.'
  );
  expect(
    damaged({
      connectors: [{ ...pack.connectors[0], secrets: [] }],
    })
  ).toBe(
    "This pack is damaged: connectors[0].secrets {{secret:GITHUB_TOKEN}} isn't listed in its secrets."
  );
  // Nothing may land outside the mod's folder, or anywhere the app writes itself.
  for (const path of ["../evil.js", "/etc/x", ".env", "status.json", "a//b"]) {
    expect(
      damaged({
        mods: [{ ...pack.mods[0], files: [{ path, text: "" }] }],
      })
    ).toStartWith("This pack is damaged: mods[0].files[0].path");
  }
  expect(
    damaged({ mods: [{ ...pack.mods[0], folder: "Dice Mod" }] })
  ).toStartWith("This pack is damaged: mods[0].folder");
  expect(damaged({ extra: true })).toStartWith("This pack is damaged");
  expect(
    damaged({
      bots: [
        {
          ...pack.bots[0],
          routines: [
            {
              name: "Oops",
              cron: "every day",
              instructions: "",
              enabled: true,
            },
          ],
        },
      ],
    })
  ).toBe(
    "This pack is damaged: bots[0].routines[0].cron isn't a schedule the app can run (5-field cron)."
  );
});

test("importing next to what's here: clashes get a suffix, the same things are shared", () => {
  const { pack } = buildPack(source(false));
  const plan = planImport(pack, {
    botNames: ["Deal Scout", "Deal Scout 2"],
    skills: [
      {
        id: "mine",
        name: "Compare sellers",
        description: "Different",
        body: "Mine",
        createdAt: 1,
      },
    ],
    connectors: [{ ...github, id: "yours", name: "My GitHub" }],
    modFolders: ["dice", "dice-2"],
    identicalMods: [],
  });
  const preview = previewOf(pack, plan);
  expect(preview.bots[0]).toMatchObject({
    name: "Deal Scout 3",
    renamedFrom: "Deal Scout",
  });
  expect(preview.skills[0]).toMatchObject({
    name: "Compare sellers 2",
    reused: false,
  });
  // Your own connector to the same server already has your token.
  expect(preview.connectors[0]).toMatchObject({
    name: "My GitHub",
    reused: true,
    secrets: [],
  });
  expect(preview.mods[0]).toMatchObject({
    folder: "dice-3",
    renamedFrom: "dice",
  });

  const again = previewOf(
    pack,
    planImport(pack, {
      ...nothingInstalled,
      skills: [{ ...compare, id: "theirs" }],
      modFolders: ["dice"],
      identicalMods: ["dice"],
    })
  );
  expect(again.bots[0]?.renamedFrom).toBeNull();
  expect(again.skills[0]?.reused).toBe(true);
  expect(again.mods[0]).toMatchObject({ folder: "dice", reused: true });
  expect(again.connectors[0]?.secrets).toEqual([
    { id: "GITHUB_TOKEN", label: "GITHUB_TOKEN" },
  ]);
});

test("what a bot cites by name, and the file it saves to", () => {
  expect(mentions(["Use /Compare sellers first"], "compare sellers")).toBe(
    true
  );
  expect(mentions(["Use comparesellers"], "compare sellers")).toBe(false);
  expect(mentions(["Ask the dice mod"], "Dice")).toBe(true);
  expect(mentions(["Paradise"], "dice")).toBe(false);
  expect(packFileName("Deal/Scout")).toBe("Deal-Scout.ngbbot");
});

test("a team's repo becomes {repo} on the way out and the new repo's name on the way in", () => {
  expect(
    withRepoPlaceholder(
      "Watch acme's CI. Not acme-web, not acmes. acme Chief fixes it.",
      "acme"
    )
  ).toBe("Watch {repo}'s CI. Not acme-web, not acmes. {repo} Chief fixes it.");

  const chief: Bot = {
    ...scout,
    id: "chief",
    name: "acme Chief",
    role: "Leads acme",
    instructions: "",
    connectorIds: [],
    projectId: "p1",
  };
  const watcher: Bot = {
    ...scout,
    id: "watcher",
    name: "acme CI Watcher",
    role: "Watches CI",
    instructions: "Hand fixes to acme Chief.",
    connectorIds: [],
    projectId: "p1",
  };
  const { pack } = buildPack({
    ...source(false),
    bots: [
      { bot: chief, routines: [], memories: [] },
      {
        bot: watcher,
        routines: [{ ...routine, botId: "watcher", name: "Watch acme CI" }],
        memories: [],
      },
    ],
    team: { repo: "acme", leadId: "chief" },
  });
  expect(pack.team).toEqual({ repo: "acme", lead: "{repo} Chief" });
  expect(pack.bots.map((bot) => bot.name)).toEqual([
    "{repo} Chief",
    "{repo} CI Watcher",
  ]);
  expect(parsePack(serializePack(pack)).ok).toBe(true);

  // The repo it joins already has a chief by that name: the lead becomes it rather than a copy.
  const preview = previewOf(
    pack,
    planImport(
      pack,
      { ...nothingInstalled, botNames: ["widgets Chief"] },
      "widgets"
    )
  );
  expect(preview.team).toEqual({ repo: "acme" });
  expect(
    preview.bots.map(({ name, lead, instructions }) => ({
      name,
      lead,
      instructions,
    }))
  ).toEqual([
    { name: "widgets Chief", lead: true, instructions: "" },
    {
      name: "widgets CI Watcher",
      lead: false,
      instructions: "Hand fixes to widgets Chief.",
    },
  ]);
  expect(preview.bots[1]?.routines[0]?.name).toBe("Watch widgets CI");

  const broken = { ...pack, team: { repo: "acme", lead: "Nobody" } };
  expect(parsePack(JSON.stringify(broken))).toEqual({
    ok: false,
    error:
      'This pack is damaged: team.lead names "Nobody", who isn\'t in the pack.',
  });
});
