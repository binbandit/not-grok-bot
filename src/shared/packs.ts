import type { Mark, ModelRef } from "@/shared/types";

// What the share sheet and the import preview see of a bot pack (.ngbbot).
// The format itself lives in the main process (src/main/packs/format.ts).

export const PACK_EXTENSION = "ngbbot";
/** Bigger than any honest pack: a few bots and their mods' code. */
export const MAX_PACK_BYTES = 64 * 1024 * 1024;

/** What sharing these bots would put in a pack, for the share sheet to offer. */
export type SharePlan = {
  /** Set when sharing a repo's chief and its teammates. */
  team: { repo: string } | null;
  bots: {
    id: string;
    name: string;
    role: string;
    mark: Mark;
    routines: { name: string; cron: string }[];
    memories: number;
    /** Its connectors, and how many secrets each leaves behind. */
    connectors: { name: string; secrets: number }[];
  }[];
  /** Skills are the whole team's; `used` marks the ones these bots cite. */
  skills: { id: string; name: string; description: string; used: boolean }[];
  /** Mods in the home folder; `used` marks the ones these bots mention. */
  mods: { folder: string; name: string; description: string; used: boolean }[];
};

export type ShareRequest = {
  botIds: string[];
  skillIds: string[];
  modFolders: string[];
  /** Memories, and the notes routines keep for their next run. */
  includeMemories: boolean;
};

/** A pack saved: where, and what it kept out (secrets, oversized files). */
export type SharedPack = { path: string; leftOut: string[] };

/** A pack read from a file, ready to preview. `text` goes back with the import. */
export type OpenedPack = {
  text: string;
  fileName: string;
  preview: PackPreview;
};

export type PackPreview = {
  exportedAt: string;
  /** A repo's team: it joins a repo the human picks, and `{repo}` in its text becomes that repo's name. */
  team: { repo: string } | null;
  bots: {
    /** A team's chief: it becomes the picked repo's chief, unless that repo already has one. */
    lead: boolean;
    /** What it'll be called here: its own name, or with a suffix when a teammate has it. */
    name: string;
    renamedFrom: string | null;
    role: string;
    mark: Mark;
    instructions: string;
    model: ModelRef | null;
    /** It wants to work in the home folder, where it could write mods. */
    homeFolder: boolean;
    routines: { name: string; cron: string; enabled: boolean }[];
    memories: number;
    /** The connectors it uses, by their name in the pack. */
    connectors: string[];
  }[];
  skills: {
    name: string;
    renamedFrom: string | null;
    description: string;
    /** The same skill is already here, so it's shared instead of copied. */
    reused: boolean;
  }[];
  connectors: {
    /** Its name in the pack, which ImportChoices.secrets is keyed by. */
    key: string;
    name: string;
    description: string;
    /** The URL, or the command line. */
    target: string;
    /** One of yours is the same server, so the bot uses it (with your secrets). */
    reused: boolean;
    secrets: { id: string; label: string }[];
  }[];
  mods: {
    folder: string;
    renamedFrom: string | null;
    name: string;
    description: string;
    files: number;
    /** The same files are already in that folder, so nothing is copied. */
    reused: boolean;
  }[];
};

export type ImportChoices = {
  /** Connector (by its name in the pack) → placeholder id → value. Blank ones stay placeholders. */
  secrets: Record<string, Record<string, string>>;
  /** Think with the pack's model; otherwise the team's default. */
  keepModel: boolean;
  /** Let a bot that asks for the home folder work there. */
  homeFolder: boolean;
};

export type ImportedPack = {
  conversationId: string;
  /** Mods copied in, all switched off until the human reviews them. */
  mods: { folder: string; name: string; description: string }[];
};
