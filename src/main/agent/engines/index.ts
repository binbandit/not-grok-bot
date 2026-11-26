import { createClaudeEngine } from "@/agent/engines/claude";
import { createCodexEngine } from "@/agent/engines/codex";
import { createGatewayEngine } from "@/agent/engines/gateway";
import type { Engine } from "@/agent/engines/types";
import type { ProviderId } from "@/shared/types";
import type { Store } from "@/store";

export function createEngines(
  store: Store,
  codexHome: string,
  version: string
) {
  return {
    gateway: createGatewayEngine(store),
    claude: createClaudeEngine(),
    codex: createCodexEngine(codexHome, version),
  } satisfies Record<ProviderId, Engine>;
}

export type Engines = ReturnType<typeof createEngines>;
