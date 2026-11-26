import type { JsonSchema } from "@/shared/ngb";

// The rules a mod's files and registrations follow, with the messages an agent
// reads in status.json when one is broken. Pure, so it's tested without Electron.

/** mods/<name>/mod.json */
export type Manifest = { name: string; description: string };

/** What the window says of a mod's ui.js. `ok` is null until a window has loaded this version. */
export type UiStatus = {
  ok: boolean | null;
  error?: string;
  /** The slots it adds to and the pieces it replaces. */
  slots: string[];
  replaces: string[];
};

/** mods/<name>/status.json, written on every load so agents can check a mod without the UI. */
export type ModStatus = {
  /** Whether the latest version loaded, main.js and ui.js both. When false, the last good version keeps running. */
  ok: boolean;
  error?: string;
  /** False when it's turned off in Settings → Mods (it isn't loaded then). */
  enabled: boolean;
  /** What main.js runs now, by the names bots, links and ngb.call use. */
  tools: string[];
  commands: string[];
  panels: string[];
  handles: string[];
  /** Present when the mod has a ui.js. */
  ui?: UiStatus;
  /** When this status was written (ISO 8601). */
  loadedAt: string;
  /** The latest error a handler, command, panel or component threw since the mod loaded. */
  runtimeError?: { in: string; error: string; at: string };
};

/** The status.json for a mod: `running` is what main.js's live version added, if one runs. */
export function modStatus(state: {
  error: string | null;
  enabled: boolean;
  running: {
    tools: string[];
    commands: string[];
    panels: string[];
    handles: string[];
  } | null;
  ui: (Omit<UiStatus, "error"> & { error: string | null }) | null;
  runtimeError: ModStatus["runtimeError"] | null;
  now: Date;
}): ModStatus {
  const uiError = state.ui?.error ?? null;
  const error = state.error ?? (uiError === null ? null : `ui.js: ${uiError}`);
  return {
    ok: error === null,
    ...(error === null ? {} : { error }),
    enabled: state.enabled,
    tools: state.running?.tools ?? [],
    commands: state.running?.commands ?? [],
    panels: state.running?.panels ?? [],
    handles: state.running?.handles ?? [],
    ...(state.ui
      ? {
          ui: {
            ok: state.ui.ok,
            ...(uiError === null ? {} : { error: uiError }),
            slots: state.ui.slots,
            replaces: state.ui.replaces,
          },
        }
      : {}),
    loadedAt: state.now.toISOString(),
    ...(state.runtimeError ? { runtimeError: state.runtimeError } : {}),
  };
}

const MANIFEST_FIELDS = ["name", "description"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseManifest(
  text: string
): { ok: true; manifest: Manifest } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error: `mod.json isn't valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!isRecord(data)) {
    return {
      ok: false,
      error: 'mod.json must be an object, like { "name": "Weather" }',
    };
  }
  const unknown = Object.keys(data).filter(
    (key) => !MANIFEST_FIELDS.includes(key)
  );
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `mod.json has unknown fields: ${unknown.join(", ")} (it takes name and description)`,
    };
  }
  const { name, description = "" } = data;
  if (typeof name !== "string" || !name.trim()) {
    return { ok: false, error: 'mod.json needs a "name" (text)' };
  }
  if (typeof description !== "string") {
    return { ok: false, error: 'mod.json\'s "description" must be text' };
  }
  return {
    ok: true,
    manifest: { name: name.trim(), description: description.trim() },
  };
}

/** Folder names become part of tool names, so they keep to what model APIs accept. */
const FOLDER = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const TOOL = /^[a-zA-Z0-9_-]+$/u;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9-]*$/u;
/** Model APIs cap tool names at 64 characters. */
const MAX_TOOL_NAME = 64;

export function folderError(folder: string): string | null {
  return FOLDER.test(folder)
    ? null
    : `The folder name "${folder}" can only have lowercase letters, digits, - and _ (at most 32), since tool names are built from it. Rename the folder.`;
}

/** What bots call a mod's tool. The prefix keeps it clear of built-in and connector tools. */
export const toolName = (mod: string, tool: string) => `mod_${mod}__${tool}`;

/** Why a tool can't be added, or null. `taken` holds this mod's tool names so far. */
export function toolError(
  mod: string,
  tool: {
    name?: unknown;
    description?: unknown;
    input?: unknown;
    run?: unknown;
  },
  taken: readonly string[]
): string | null {
  const { name } = tool;
  if (typeof name !== "string" || !TOOL.test(name)) {
    return `ngb.tool: name ${JSON.stringify(name)} can only have letters, digits, _ and -`;
  }
  const full = toolName(mod, name);
  if (full.length > MAX_TOOL_NAME) {
    return `ngb.tool: "${full}" is ${full.length} characters; tool names can be at most ${MAX_TOOL_NAME}. Shorten the tool or folder name.`;
  }
  if (taken.includes(full)) {
    return `ngb.tool: this mod already has a tool named "${name}"`;
  }
  if (typeof tool.description !== "string" || !tool.description.trim()) {
    return `ngb.tool "${name}": needs a description, so bots know when to use it`;
  }
  if (typeof tool.run !== "function") {
    return `ngb.tool "${name}": run must be a function`;
  }
  return tool.input === undefined ? null : inputError(name, tool.input);
}

function inputError(name: string, input: unknown): string | null {
  if (!isRecord(input) || input.type !== "object") {
    return `ngb.tool "${name}": input must be a JSON Schema object, like { type: "object", properties: { city: { type: "string" } } }`;
  }
  if (input.properties !== undefined && !isRecord(input.properties)) {
    return `ngb.tool "${name}": input.properties must be an object`;
  }
  return null;
}

/** A tool without input still takes an (empty) object, which every model API expects. */
export const inputSchemaOf = (input: JsonSchema | undefined): JsonSchema =>
  input ?? { type: "object", properties: {} };

/** Why a command, panel or handler can't be added, or null. `taken` holds this mod's ids of that kind. */
export function entryError(
  kind: "command" | "panel" | "handle",
  entry: { id?: unknown; title?: unknown },
  callback: { name: "run" | "render" | "handler"; value: unknown },
  taken: readonly string[]
): string | null {
  const { id, title } = entry;
  if (typeof id !== "string" || !ID.test(id)) {
    return `ngb.${kind}: id ${JSON.stringify(id)} can only have letters, digits and - (and can't start with -)`;
  }
  if (taken.includes(id)) {
    return `ngb.${kind}: this mod already has a ${kind} "${id}"`;
  }
  if (kind !== "handle" && (typeof title !== "string" || !title.trim())) {
    return `ngb.${kind} "${id}": needs a title`;
  }
  return typeof callback.value === "function"
    ? null
    : `ngb.${kind} "${id}": ${callback.name} must be a function`;
}

const SLASH = /[/\\]/u;

/** ui.js and its files reach the window as ngb-mod://<folder>/<version>/<path>. */
export const MOD_SCHEME = "ngb-mod";

/**
 * The mod file a ngb-mod: URL asks for, or null when it names no file inside
 * a mod's folder. The version is there only so each reload imports afresh.
 */
export function modFileOf(
  url: string
): { folder: string; path: string[] } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const [, version, ...path] = parsed.pathname.split("/").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return "..";
    }
  });
  const folder = parsed.hostname;
  // Decoding can turn %2F into a slash, so a segment must still be one plain name.
  const unsafe = path.some(
    (part) => !part || part === "." || part === ".." || SLASH.test(part)
  );
  if (
    parsed.protocol !== `${MOD_SCHEME}:` ||
    folderError(folder) ||
    !version ||
    path.length === 0 ||
    unsafe
  ) {
    return null;
  }
  return { folder, path };
}
