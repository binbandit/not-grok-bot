import type { Engines } from "@/agent/engines";
import type { ProviderModel, SubscriptionId } from "@/shared/api";
import { backgroundModel, lightModel } from "@/shared/models";
import type { ModelRef } from "@/shared/types";
import type { Store } from "@/store";

// A light routine thinks with its provider's light model, and other
// background work at low effort (see lightModel and backgroundModel in
// shared/models.ts). Which model is light and which efforts a model takes
// come from the provider's own model list, which takes a moment to ask for,
// so a list is kept for an hour.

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

  const listFor = (model: ModelRef) =>
    model.provider === "gateway" ? null : modelsOf(model.provider);

  return {
    /** What a turn runs on instead of `model`: a light routine's light model, or background work's lower effort. */
    async for(
      model: ModelRef,
      turn: { light: boolean; background: boolean }
    ): Promise<ModelRef> {
      if (turn.light) {
        return lightModel(model, store.settings(), await listFor(model));
      }
      return turn.background
        ? backgroundModel(model, await listFor(model))
        : model;
    },
  };
}
