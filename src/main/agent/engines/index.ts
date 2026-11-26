import { createClaudeEngine } from "@/agent/engines/claude";
import { createCodexEngine } from "@/agent/engines/codex";
import { createCopilotEngine } from "@/agent/engines/copilot";
import { createGatewayEngine } from "@/agent/engines/gateway";
import type { Engine } from "@/agent/engines/types";
import type { ProviderId } from "@/shared/types";
import type { Store } from "@/store";

/** Codex and Copilot each get a home of their own in the app's data, which holds their sign-in. */
export function createEngines(
  store: Store,
  homes: { codex: string; copilot: string },
  version: string
) {
  return {
    gateway: createGatewayEngine(store),
    claude: createClaudeEngine(),
    codex: createCodexEngine(homes.codex, version),
    copilot: createCopilotEngine(homes.copilot, version),
  } satisfies Record<ProviderId, Engine>;
}

export type Engines = ReturnType<typeof createEngines>;
