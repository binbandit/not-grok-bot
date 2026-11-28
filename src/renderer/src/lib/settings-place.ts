// Copy all over the app says where to fix something ("Sign in from
// Settings → Models"), or names what's set up there ("Couldn't reach the AI
// gateway"). Where it does, the line can take you there.

const TABS = {
  General: "general",
  Models: "models",
  Permissions: "permissions",
  Connectors: "connectors",
  Skills: "skills",
  Mods: "mods",
  Data: "data",
  Developer: "developer",
} as const;

const SETTINGS_PLACE =
  /Settings → (?<tab>General|Models|Permissions|Connectors|Skills|Mods|Data|Developer)\b/u;

export type SettingsPlace = (typeof TABS)[keyof typeof TABS];

/** Trouble with the gateway (unreachable, rate limited) is fixed where it's set up. */
const GATEWAY = /\bAI gateway\b/u;

/** The Settings tab a line of text sends you to, if it names one. */
export function settingsPlaceIn(text: string): SettingsPlace | null {
  const tab = SETTINGS_PLACE.exec(text)?.groups?.tab as
    | keyof typeof TABS
    | undefined;
  if (tab) {
    return TABS[tab];
  }
  return GATEWAY.test(text) ? "models" : null;
}
