import type { ProviderStatus, SubscriptionId } from "@/shared/api";
import { PROVIDER_NAMES } from "@/shared/models";
import type { ProviderId } from "@/shared/types";

// On first run the app looks for Claude Code, Codex and Copilot CLI on this
// Mac and starts on the best plan it finds, saying what it found. The AI
// gateway is there when none of them is.

export type Detected = Record<SubscriptionId, ProviderStatus>;

/** Best first: the order a team falls back in, too. */
const PREFERRED: SubscriptionId[] = ["claude", "codex", "copilot"];

/** The app each plan runs through. */
const APPS: Record<SubscriptionId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  copilot: "Copilot CLI",
};

const signedIn = (detected: Detected) =>
  PREFERRED.filter((provider) => detected[provider].state === "ready");

/** A signed-in plan, else one that's installed and only needs a sign-in, else the gateway. */
export function bestProvider(detected: Detected): ProviderId {
  return (
    signedIn(detected)[0] ??
    PREFERRED.find((provider) => detected[provider].state === "signed-out") ??
    "gateway"
  );
}

/** The other signed-in plans, which take over when `chosen` can't take a turn. */
export const backupsFor = (detected: Detected, chosen: ProviderId) =>
  signedIn(detected).filter((provider) => provider !== chosen);

/** "A, B and C". */
const listed = (names: string[]) =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : (names[0] ?? "");

/**
 * What onboarding says it found, for the provider it picked. Nothing when the
 * app it found only needs a sign-in: the sign-in row below says just that.
 */
export function foundLine(detected: Detected, best: ProviderId): string | null {
  if (best === "gateway") {
    return "Claude Code, Codex and Copilot CLI aren't on this Mac. Connect an AI gateway, or install one of them and open the app again.";
  }
  const plan = PROVIDER_NAMES[best];
  const status = detected[best];
  if (status.state !== "ready") {
    return null;
  }
  const backups = backupsFor(detected, best).map((id) => PROVIDER_NAMES[id]);
  const takeOver =
    backups.length > 0
      ? ` When it runs out, ${listed(backups)} ${backups.length > 1 ? "take" : "takes"} over.`
      : "";
  // A gateway or a cloud the human set the app up with, not the plan's own sign-in.
  return status.via
    ? `${APPS[best]} is set up with ${status.via}. Bots will think with ${plan} through it.${takeOver}`
    : `${APPS[best]} is signed in. Bots will think with your ${plan} plan.${takeOver}`;
}
