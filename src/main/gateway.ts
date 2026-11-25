import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { generateText } from "ai";
import { safeStorage } from "electron";
import { describeError } from "@/errors";
import type { GatewayDraft, GatewayTest } from "@/shared/api";
import type { Store } from "@/store";

// Any OpenAI-compatible endpoint works: OpenAI, OpenRouter, Vercel AI Gateway,
// Cloudflare AI Gateway, LiteLLM, Ollama, LM Studio, or your own proxy.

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

export function createModel(
  baseURL: string,
  apiKey: string,
  model: string
): LanguageModel {
  const provider = createOpenAICompatible({
    name: "gateway",
    baseURL: trimSlash(baseURL),
    apiKey: apiKey || undefined,
    includeUsage: true,
  });
  return provider.chatModel(model);
}

/** The model configured in settings, or an explanation of what is missing. */
/** The gateway model, or a bot's own choice of model on the same gateway. */
export function configuredModel(
  store: Store,
  override?: string
): { model: LanguageModel } | { error: string } {
  const { gateway } = store.settings();
  const model = override?.trim() || gateway.model;
  if (!(gateway.baseURL && model)) {
    return {
      error:
        "No AI gateway is set up yet. Open Settings → AI Gateway to connect one.",
    };
  }
  return { model: createModel(gateway.baseURL, readApiKey(store), model) };
}

/** Drafts may omit the key to mean "use the saved one". */
const draftKey = (store: Store, draft: Pick<GatewayDraft, "apiKey">) =>
  draft.apiKey ?? readApiKey(store);

export async function listModels(
  store: Store,
  draft: Pick<GatewayDraft, "baseURL" | "apiKey">
): Promise<string[]> {
  const apiKey = draftKey(store, draft);
  const response = await fetch(`${trimSlash(draft.baseURL)}/models`, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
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
      model: createModel(draft.baseURL, draftKey(store, draft), draft.model),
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
