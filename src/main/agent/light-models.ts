import type { Engines } from "@/agent/engines";
import type { ProviderModel, SubscriptionId } from "@/shared/api";
import { lightModel } from "@/shared/models";
import type { ModelRef } from "@/shared/types";
import type { Store } from "@/store";

// A light routine thinks with its provider's light model (see lightModel in
// shared/models.ts). Which one that is comes from the provider's own model
// list, which takes a moment to ask for, so a list is kept for an hour.

const FRESH_MS = 60 * 60_000;

export function createLightModels(store: Store, engines: Engines) {
  const lists = new Map<
    SubscriptionId,
    { at: number; models: Promise<ProviderModel[] | null> }
  >();

  /** The provider's models, or null when it can't say (signed out, say); that isn't kept. */
  function modelsOf(provider: SubscriptionId) {
    const known = lists.get(provider);
    if (known && Date.now() - known.at < FRESH_MS) {
      return known.models;
    }
    const models = engines[provider]
      .status()
      .then((status) => (status.state === "ready" ? status.models : null))
      .catch(() => null)
      .then((found) => {
        if (!found) {
          lists.delete(provider);
        }
        return found;
      });
    lists.set(provider, { at: Date.now(), models });
    return models;
  }

  return {
    /** What a light routine's turn runs on instead of `model`. */
    async for(model: ModelRef): Promise<ModelRef> {
      const models =
        model.provider === "gateway" ? null : await modelsOf(model.provider);
      return lightModel(model, store.settings(), models);
    },
  };
}
