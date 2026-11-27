import type { ProviderModel } from "@/shared/api";
import type {
  Bot,
  Effort,
  ModelRef,
  ProviderId,
  Settings,
} from "@/shared/types";

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "ChatGPT",
  copilot: "GitHub Copilot",
  gateway: "AI gateway",
};

export const EFFORT_NAMES: Record<Effort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** The team's model on a provider: the one picked for it in Settings → Models. */
export const teamModel = (
  settings: Settings,
  provider: ProviderId
): ModelRef =>
  provider === "gateway"
    ? { provider, model: settings.gateway.model }
    : { provider, ...settings[provider] };

/** The model a bot thinks with: its own choice, or the team's default. */
export function modelFor(
  settings: Settings,
  bot?: Pick<Bot, "model">
): ModelRef {
  return bot?.model ?? teamModel(settings, settings.provider);
}

/** "Claude · Opus · High effort", "ChatGPT", or a gateway's model ID. */
export function describeModel({ provider, model, effort }: ModelRef): string {
  if (provider === "gateway") {
    return model || "No model yet";
  }
  return [
    PROVIDER_NAMES[provider],
    model && model !== "default" ? model : null,
    effort ? `${EFFORT_NAMES[effort]} effort` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

// Light routines (quick checks like watching CI) think with the provider's
// light model at low effort. Each engine marks its pick on the models it
// lists (ProviderModel.light), from what the provider says of them, so a
// renamed or retired model never leaves a hardcoded name behind.

/** Claude Code's alias for its fastest model, which resolves on every plan. */
export const CLAUDE_LIGHT = "haiku";
const HAIKU = /haiku/iu;

/** Claude's pick: the Haiku alias, or failing that any Haiku the plan lists. */
export const lightClaudeModel = (
  models: readonly Pick<ProviderModel, "id" | "label">[]
) =>
  (
    models.find((model) => model.id === CLAUDE_LIGHT) ??
    models.find((model) => HAIKU.test(`${model.id} ${model.label}`))
  )?.id ?? CLAUDE_LIGHT;

/** What a model's name or description calls the small, cheap kind ("Fast and affordable model for easier tasks", "codex-mini"). */
const LIGHT_WORDS =
  /\b(?:affordable|cheap(?:er|est)?|easier|simpler|light(?:weight)?|small(?:er|est)?|mini|nano|lite)\b/iu;

/**
 * Codex's pick. model/list doesn't give sizes, so it's the first model whose
 * name or description calls it small or affordable, preferring one Codex
 * hasn't superseded with an upgrade.
 */
export function lightCodexModel(
  models: readonly {
    id: string;
    displayName: string;
    description?: string;
    upgrade?: string | null;
  }[]
): string | undefined {
  const light = models.filter((model) =>
    LIGHT_WORDS.test(
      `${model.id} ${model.displayName} ${model.description ?? ""}`
    )
  );
  return (light.find((model) => !model.upgrade) ?? light[0])?.id;
}

/**
 * Copilot's pick: a model that costs no premium requests on paid plans (a 0×
 * multiplier), the kind its picker calls lightweight first. Without one, the
 * cheapest lightweight model.
 */
export function lightCopilotModel(
  models: readonly { id: string; multiplier?: number; category?: string }[]
): string | undefined {
  const lightweight = (list: typeof models) =>
    list.filter((model) => model.category === "lightweight");
  const included = models.filter((model) => model.multiplier === 0);
  if (included.length > 0) {
    return (lightweight(included)[0] ?? included[0])?.id;
  }
  return lightweight(models).toSorted(
    (a, b) =>
      (a.multiplier ?? Number.POSITIVE_INFINITY) -
      (b.multiplier ?? Number.POSITIVE_INFINITY)
  )[0]?.id;
}

/**
 * What a light routine thinks with instead of `model`: its provider's light
 * model (marked in `models`, the provider's list, or Haiku on Claude) at low
 * effort when the model takes one, or the gateway's light model from Settings
 * → Models. With no light model known it stays on `model`, at low effort if
 * it can.
 */
export function lightModel(
  model: ModelRef,
  settings: Pick<Settings, "gateway">,
  models: readonly ProviderModel[] | null
): ModelRef {
  if (model.provider === "gateway") {
    return {
      provider: "gateway",
      model: settings.gateway.lightModel?.trim() || model.model,
    };
  }
  const light = models?.find((option) => option.light);
  const id =
    light?.id ?? (model.provider === "claude" ? CLAUDE_LIGHT : model.model);
  const takesLow = models
    ?.find((option) => option.id === id)
    ?.efforts?.includes("low");
  return takesLow
    ? { provider: model.provider, model: id, effort: "low" }
    : { provider: model.provider, model: id };
}
