import type { Engines } from "@/agent/engines";
import type { PlansStore } from "@/agent/engines/plans";
import type { ProviderStatus, SubscriptionId } from "@/shared/api";

// Checking a plan means asking the app on this Mac (Claude Code, Codex,
// Copilot CLI), which can take a few seconds. Settings → Models and onboarding
// often ask about the same one at once, so a check in flight is shared.

/** Long enough for a slow first start; past it, onboarding moves on without that app. */
const DETECT_TIMEOUT_MS = 20_000;

export function createProviderChecks(engines: Engines, plans: PlansStore) {
  const inFlight = new Map<SubscriptionId, Promise<ProviderStatus>>();

  function status(provider: SubscriptionId) {
    const known = inFlight.get(provider);
    if (known) {
      return known;
    }
    const check = engines[provider]
      .status()
      .then((result) => {
        // Signing in again is how a signed-out provider comes back.
        if (result.state === "ready") {
          plans.signedIn(provider);
        }
        return result;
      })
      .finally(() => inFlight.delete(provider));
    inFlight.set(provider, check);
    return check;
  }

  /** A check that gives up after a while, saying so. */
  async function patient(provider: SubscriptionId) {
    const late = Promise.withResolvers<ProviderStatus>();
    const timer = setTimeout(
      () => late.resolve({ state: "error", error: "It didn't answer." }),
      DETECT_TIMEOUT_MS
    );
    try {
      return await Promise.race([status(provider), late.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** What's on this Mac and signed in, for onboarding to pick from. */
  async function detect(): Promise<Record<SubscriptionId, ProviderStatus>> {
    const [claude, codex, copilot] = await Promise.all([
      patient("claude"),
      patient("codex"),
      patient("copilot"),
    ]);
    return { claude, codex, copilot };
  }

  return { status, detect };
}
