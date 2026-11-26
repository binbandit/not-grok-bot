import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { generateText } from "ai";
import { safeStorage } from "electron";
import { describeError } from "@/errors";
import type { GatewayDraft, GatewayTest } from "@/shared/api";
import type { GatewayPresetId } from "@/shared/types";
import { gatewayPreset } from "@/shared/types";
import type { Store } from "@/store";

// Any OpenAI-compatible endpoint works: OpenAI, OpenRouter, Portkey, Vercel AI
// Gateway, Cloudflare AI Gateway, LiteLLM, Ollama, LM Studio, or your own proxy.

const API_KEY = "gatewayApiKey";

export function readApiKey(store: Store): string {
  const saved = store.secret(API_KEY);
  if (!saved) {
    return "";
  }
  const [scheme, payload = ""] = saved.split(":", 2) as [string, string?];
  const bytes = Buffer.from(payload, "base64");
  return scheme === "enc"
    ? safeStorage.decryptString(bytes)
    : bytes.toString("utf8");
}

export function saveApiKey(store: Store, apiKey: string) {
  // The OS keychain protects the key when available; otherwise it is stored as-is.
  const value = safeStorage.isEncryptionAvailable()
    ? `enc:${safeStorage.encryptString(apiKey).toString("base64")}`
    : `raw:${Buffer.from(apiKey).toString("base64")}`;
  store.saveSecret(API_KEY, apiKey ? value : "");
}

const TRAILING_SLASHES = /\/+$/u;
const trimSlash = (url: string) => url.trim().replace(TRAILING_SLASHES, "");

type Endpoint = Pick<GatewayDraft, "baseURL" | "preset">;

/** How the key is sent: as a bearer token, or in the header the gateway asks for (Portkey). */
function authHeaders(preset: GatewayPresetId, apiKey: string) {
  if (!apiKey) {
    return {};
  }
  const header = gatewayPreset(preset)?.keyHeader;
  return header ? { [header]: apiKey } : { Authorization: `Bearer ${apiKey}` };
}

export function createModel(
  endpoint: Endpoint,
  apiKey: string,
  model: string
): LanguageModel {
  const provider = createOpenAICompatible({
    name: "gateway",
    baseURL: trimSlash(endpoint.baseURL),
    headers: authHeaders(endpoint.preset, apiKey),
    includeUsage: true,
  });
  return provider.chatModel(model);
}

/** A model on the saved gateway; an empty ID means the gateway's default model. */
export function gatewayModel(store: Store, model: string): LanguageModel {
  const { gateway } = store.settings();
  const id = model.trim() || gateway.model;
  if (!(gateway.baseURL && id)) {
    throw new Error(
      "No AI gateway is set up yet. Open Settings → Models to connect one."
    );
  }
  return createModel(gateway, readApiKey(store), id);
}

/** Drafts may omit the key to mean "use the saved one". */
const draftKey = (store: Store, draft: Pick<GatewayDraft, "apiKey">) =>
  draft.apiKey ?? readApiKey(store);

export async function listModels(
  store: Store,
  draft: Pick<GatewayDraft, "baseURL" | "apiKey" | "preset">
): Promise<string[]> {
  const response = await fetch(`${trimSlash(draft.baseURL)}/models`, {
    headers: authHeaders(draft.preset, draftKey(store, draft)),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    return [];
  }
  const body = (await response.json()) as { data?: { id?: unknown }[] };
  return (body.data ?? [])
    .map((entry) => entry.id)
    .filter((id): id is string => typeof id === "string")
    .sort((a, b) => a.localeCompare(b));
}

export async function testGateway(
  store: Store,
  draft: GatewayDraft
): Promise<GatewayTest> {
  if (!(draft.baseURL && draft.model)) {
    return { ok: false, error: "Add a base URL and a model first." };
  }
  const started = Date.now();
  try {
    const { text } = await generateText({
      model: createModel(draft, draftKey(store, draft), draft.model),
      prompt: "Reply with the single word: ready",
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(45_000),
    });
    return {
      ok: true,
      reply: text.trim().slice(0, 80),
      ms: Date.now() - started,
    };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}
