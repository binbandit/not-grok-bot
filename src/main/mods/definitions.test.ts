import { expect, test } from "bun:test";
import {
  entryError,
  folderError,
  modFileOf,
  modStatus,
  parseManifest,
  toolError,
  toolName,
} from "@/mods/definitions";
import { describeModError } from "@/shared/mod-errors";

const run = () => "ok";

test("a manifest needs a name, takes a description, and names fields it doesn't know", () => {
  expect(parseManifest('{ "name": " Dice " }')).toEqual({
    ok: true,
    manifest: { name: "Dice", description: "" },
  });
  expect(parseManifest('{ "name": "Dice", "description": "Rolls" }')).toEqual({
    ok: true,
    manifest: { name: "Dice", description: "Rolls" },
  });
  expect(parseManifest("{ name: Dice }")).toMatchObject({
    ok: false,
    error: expect.stringContaining("isn't valid JSON"),
  });
  expect(parseManifest("[]")).toMatchObject({ ok: false });
  expect(parseManifest('{ "description": "Rolls" }')).toEqual({
    ok: false,
    error: 'mod.json needs a "name" (text)',
  });
  expect(parseManifest('{ "name": "Dice", "descripton": "Rolls" }')).toEqual({
    ok: false,
    error:
      "mod.json has unknown fields: descripton (it takes name and description)",
  });
});

test("tools are prefixed with their mod, and bad ones say why", () => {
  expect(toolName("dice", "roll")).toBe("mod_dice__roll");
  expect(folderError("dice-2")).toBeNull();
  expect(folderError("My Dice")).toContain("Rename the folder");

  const roll = { name: "roll", description: "Roll a die", run };
  expect(toolError("dice", roll, [])).toBeNull();
  expect(toolError("dice", roll, ["mod_dice__roll"])).toContain(
    'already has a tool named "roll"'
  );
  expect(toolError("dice", { ...roll, name: "roll dice" }, [])).toContain(
    "can only have letters, digits, _ and -"
  );
  expect(toolError("dice", { ...roll, name: "x".repeat(60) }, [])).toContain(
    "at most 64"
  );
  expect(toolError("dice", { ...roll, description: "" }, [])).toContain(
    "needs a description"
  );
  expect(
    toolError("dice", { ...roll, input: { type: "string" } }, [])
  ).toContain("input must be a JSON Schema object");
  expect(
    toolError(
      "dice",
      { ...roll, input: { type: "object", properties: { sides: {} } } },
      []
    )
  ).toBeNull();
});

test("commands and panels need an id, a title and their callback", () => {
  const callback = { name: "run", value: run } as const;
  expect(
    entryError("command", { id: "lucky", title: "Lucky" }, callback, [])
  ).toBeNull();
  expect(
    entryError("command", { id: "-lucky", title: "Lucky" }, callback, [])
  ).toContain("can't start with -");
  expect(
    entryError("panel", { id: "waiting", title: "Waiting" }, callback, [
      "waiting",
    ])
  ).toContain('already has a panel "waiting"');
  expect(
    entryError(
      "panel",
      { id: "waiting", title: "Waiting" },
      { name: "render", value: 1 },
      []
    )
  ).toBe('ngb.panel "waiting": render must be a function');
});

test("status.json says what runs, and leaves out what didn't happen", () => {
  const now = new Date("2026-01-01T09:00:00.000Z");
  const running = {
    tools: ["mod_dice__roll"],
    commands: ["lucky"],
    panels: [],
    handles: ["roll"],
  };
  const base = { enabled: true, running, ui: null, runtimeError: null, now };
  expect(modStatus({ ...base, error: null })).toEqual({
    ok: true,
    enabled: true,
    tools: ["mod_dice__roll"],
    commands: ["lucky"],
    panels: [],
    handles: ["roll"],
    loadedAt: "2026-01-01T09:00:00.000Z",
  });
  // A broken save: the error, and what the last good version still provides.
  expect(
    modStatus({
      ...base,
      error: "SyntaxError: Unexpected token (main.js:3)",
      runtimeError: { in: "command lucky", error: "Boom", at: "then" },
    })
  ).toMatchObject({
    ok: false,
    error: "SyntaxError: Unexpected token (main.js:3)",
    tools: ["mod_dice__roll"],
    runtimeError: { in: "command lucky", error: "Boom", at: "then" },
  });
  expect(
    modStatus({ ...base, error: null, enabled: false, running: null })
  ).toMatchObject({ ok: true, enabled: false, tools: [], handles: [] });
});

test("a ui.js that fails makes the mod fail, and one not loaded yet doesn't", () => {
  const now = new Date("2026-01-01T09:00:00.000Z");
  const base = {
    error: null,
    enabled: true,
    running: null,
    runtimeError: null,
    now,
  };
  const ui = { slots: ["sidebar.bottom"], replaces: ["message.bot"] };
  expect(
    modStatus({
      ...base,
      ui: { ...ui, ok: false, error: "TypeError: x (ui.js:2:5)" },
    })
  ).toMatchObject({
    ok: false,
    error: "ui.js: TypeError: x (ui.js:2:5)",
    ui: { ok: false, error: "TypeError: x (ui.js:2:5)", ...ui },
  });
  expect(
    modStatus({ ...base, ui: { ...ui, ok: null, error: null } })
  ).toMatchObject({
    ok: true,
    ui: { ok: null, ...ui },
  });
});

test("mod files are read from the mod's own folder only", () => {
  expect(modFileOf("ngb-mod://dice/3/ui.js")).toEqual({
    folder: "dice",
    path: ["ui.js"],
  });
  expect(modFileOf("ngb-mod://dice/3/lib/util%20one.js")).toEqual({
    folder: "dice",
    path: ["lib", "util one.js"],
  });
  for (const url of [
    "ngb-mod://dice/3/../secrets.txt",
    "ngb-mod://dice/3/..%2F..%2Fsecrets.txt",
    "ngb-mod://dice/3/",
    "ngb-mod://Dice!/3/ui.js",
    "https://dice/3/ui.js",
    "not a url",
  ]) {
    expect(modFileOf(url)).toBeNull();
  }
});

test("errors name the mod file and line, without the reload query", () => {
  const folder = "file:///Users/sam/.config/not-grok-bot/mods/dice";
  const thrown = new TypeError("ngb.toool is not a function");
  thrown.stack = `TypeError: ngb.toool is not a function\n    at setup (${folder}/main.js?ngb-v=3:4:7)\n    at load (file:///app/out/main/index.js:1:1)`;
  expect(describeModError(thrown, folder)).toBe(
    "TypeError: ngb.toool is not a function (main.js:4:7)"
  );

  // Node puts a syntax error's location on the stack's first line.
  const syntax = new SyntaxError("Unexpected token '}'");
  syntax.stack = `${folder}/lib/util.js?ngb-v=2:9\n}\n^\n\nSyntaxError: Unexpected token '}'`;
  expect(describeModError(syntax, folder)).toBe(
    "SyntaxError: Unexpected token '}' (lib/util.js:9)"
  );

  // In the window, the reload version leads the path.
  const inWindow = new TypeError("boom");
  inWindow.stack =
    "TypeError: boom\n    at Widget (ngb-mod://dice/12/ui.js:7:3)";
  expect(describeModError(inWindow, "ngb-mod://dice")).toBe(
    "TypeError: boom (ui.js:7:3)"
  );

  expect(describeModError(new Error("plain"), folder)).toBe("plain");
  expect(describeModError("a string", folder)).toBe("a string");
});
