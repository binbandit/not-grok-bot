// Copy all over the app says where to fix something ("Sign in from
// Settings → Models"), or names what's fixed there ("Couldn't reach the AI
// gateway", "Your Claude plan's limit is reached"). Where it does, the line
// can take you there.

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

type TabTitle = keyof typeof TABS;
export type SettingsPlace = (typeof TABS)[TabTitle];

const SETTINGS_PLACE =
  /Settings → (?<tab>General|Models|Permissions|Connectors|Skills|Mods|Data|Developer)\b/u;
/** Trouble with the gateway (unreachable, rate limited) is fixed where it's set up. */
const GATEWAY = /\bAI gateway\b/u;
/** A plan that ran out with nothing to take over: another can be lined up ("When a plan runs out"). */
const PLAN_LIMIT = /\bplan's limit is reached\b/u;

/** Where a line of text sends you to fix what it says, and what the button says. */
export type Fix = { tab: SettingsPlace; where: string; label: string };

const fix = (title: TabTitle, label = "Fix it"): Fix => ({
  tab: TABS[title],
  where: `Settings → ${title}`,
  label,
});

export function fixIn(text: string): Fix | null {
  const tab = SETTINGS_PLACE.exec(text)?.groups?.tab as TabTitle | undefined;
  if (tab) {
    return fix(tab);
  }
  if (GATEWAY.test(text)) {
    return fix("Models");
  }
  return PLAN_LIMIT.test(text) ? fix("Models", "Use another plan") : null;
}
