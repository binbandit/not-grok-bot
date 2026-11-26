import type { Bot, ModelRef, ProviderId, Settings } from "@/shared/types";

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  claude: "Claude",
  codex: "ChatGPT",
  gateway: "AI gateway",
};

/** The model a bot thinks with: its own choice, or the team's default. */
export const modelFor = (
  settings: Settings,
  bot?: Pick<Bot, "model">
): ModelRef =>
  bot?.model ?? {
    provider: settings.provider,
    model: settings[settings.provider].model,
  };

/** "Claude · Opus", "ChatGPT", or a gateway's model ID. */
export function describeModel({ provider, model }: ModelRef): string {
  if (provider === "gateway") {
    return model || "No model yet";
  }
  const named = model && model !== "default";
  return named
    ? `${PROVIDER_NAMES[provider]} · ${model}`
    : PROVIDER_NAMES[provider];
}
