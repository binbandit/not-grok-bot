import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { generateText } from "ai";
import { safeStorage } from "electron";
import { describeError } from "@/errors";
import type { GatewayDraft, GatewayTest } from "@/shared/api";
import { gatewayEndpoint, sameGateway } from "@/shared/gateway-endpoint";
import type { GatewayPresetId } from "@/shared/types";
import { gatewayPreset } from "@/shared/types";
import type { Store } from "@/store";

// Any OpenAI-compatible endpoint works: OpenAI, OpenRouter, Portkey, Vercel AI
// Gateway, Cloudflare AI Gateway, LiteLLM, Ollama, LM Studio, or your own proxy.

const API_KEY = "gatewayApiKey";

/**
 * The saved key and the gateway it was saved for. It's only ever sent there:
 * typing another URL in Settings, or saving one without a new key, never hands
 * it to a different gateway.
 */
type SavedKey = { endpoint: string; key: string };

const isSavedKey = (value: unknown): value is SavedKey =>
  typeof value === "object" &&
  value !== null &&
  "endpoint" in value &&
  typeof value.endpoint === "string" &&
  "key" in value &&
  typeof value.key === "string";

function readSavedKey(store: Store): SavedKey | null {
  const saved = store.secret(API_KEY);
  if (!saved) {
    return null;
  }
  const [scheme, payload = ""] = saved.split(":", 2) as [string, string?];
  const bytes = Buffer.from(payload, "base64");
  const text =
    scheme === "enc"
      ? safeStorage.decryptString(bytes)
      : bytes.toString("utf8");
  try {
    const parsed: unknown = JSON.parse(text);
    if (isSavedKey(parsed)) {
      return parsed;
    }
  } catch {
    // A key saved before keys were bound to their gateway: it's the bare key.
  }
  return { endpoint: store.settings().gateway.baseURL, key: text };
}

/** The saved key, if it belongs to the gateway at `baseURL`; otherwise none. */
export function readApiKey(store: Store, baseURL: string): string {
  const saved = readSavedKey(store);
  return saved && sameGateway(saved.endpoint, baseURL) ? saved.key : "";
}

function saveApiKey(store: Store, key: string, baseURL: string) {
  const text = JSON.stringify({
    endpoint: gatewayEndpoint(baseURL),
    key,
  } satisfies SavedKey);
  // The OS keychain protects the key when available; otherwise it is stored as-is.
  const value = safeStorage.isEncryptionAvailable()
    ? `enc:${safeStorage.encryptString(text).toString("base64")}`
    : `raw:${Buffer.from(text).toString("base64")}`;
  store.saveSecret(API_KEY, key ? value : "");
}

/**
 * Saves the gateway. Without a new key the saved one stays only if the
 * gateway is the same; a different gateway starts with no key.
 */
export function saveGateway(store: Store, draft: GatewayDraft) {
  const settings = store.settings();
  const baseURL = draft.baseURL.trim();
  const key = draft.apiKey?.trim() ?? readApiKey(store, baseURL);
  saveApiKey(store, key, baseURL);
  store.saveSettings({
    ...settings,
    gateway: {
      preset: draft.preset,
      baseURL,
      model: draft.model.trim(),
      vision: draft.vision,
      hasApiKey: key !== "",
      lightModel:
        (draft.lightModel ?? settings.gateway.lightModel)?.trim() || undefined,
    },
  });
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

/**
 * Requests that carry the key never follow a redirect: fetch drops
 * Authorization when one changes origin, but not a header like Portkey's.
 */
const noRedirects: typeof fetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    fetch(input, { ...init, redirect: "error" }),
  { preconnect: fetch.preconnect }
);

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
    fetch: noRedirects,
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
  return createModel(gateway, readApiKey(store, gateway.baseURL), id);
}

/** Drafts may omit the key to mean "the saved one", which only goes to its own gateway. */
const draftKey = (
  store: Store,
  draft: Pick<GatewayDraft, "apiKey" | "baseURL">
) => draft.apiKey ?? readApiKey(store, draft.baseURL);

export async function listModels(
  store: Store,
  draft: Pick<GatewayDraft, "baseURL" | "apiKey" | "preset">
): Promise<string[]> {
  const response = await noRedirects(`${trimSlash(draft.baseURL)}/models`, {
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
