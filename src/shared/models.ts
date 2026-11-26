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

/** The model a bot thinks with: its own choice, or the team's default. */
export function modelFor(
  settings: Settings,
  bot?: Pick<Bot, "model">
): ModelRef {
  if (bot?.model) {
    return bot.model;
  }
  const { provider } = settings;
  return provider === "gateway"
    ? { provider, model: settings.gateway.model }
    : { provider, ...settings[provider] };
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
