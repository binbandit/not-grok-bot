import { Check, CircleAlert, Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button, cx, Field, inputClass, Toggle } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type { GatewayDraft, GatewayTest } from "@/shared/api";
import { sameGateway } from "@/shared/gateway-endpoint";
import type { GatewayPresetId } from "@/shared/types";
import { GATEWAY_PRESETS, gatewayPreset } from "@/shared/types";

/**
 * Connect any OpenAI-compatible gateway. `onSaved` runs after a successful
 * save. `withLightModel` also asks for the model light routines use.
 */
export function GatewayForm({
  submitLabel,
  onSaved,
  withLightModel = false,
}: {
  submitLabel: string;
  onSaved?: () => void;
  withLightModel?: boolean;
}) {
  const saved = useStore((state) => state.settings.gateway);
  const [preset, setPreset] = useState<GatewayPresetId>(saved.preset);
  const [baseURL, setBaseURL] = useState(
    saved.baseURL || GATEWAY_PRESETS[0].baseURL
  );
  const [model, setModel] = useState(saved.model);
  const [lightModel, setLightModel] = useState(saved.lightModel ?? "");
  const [vision, setVision] = useState(saved.vision);
  // undefined means "keep the saved key".
  const [apiKey, setApiKey] = useState<string | undefined>(undefined);
  const [models, setModels] = useState<string[]>([]);
  const [test, setTest] = useState<GatewayTest | "running" | null>(null);
  // A test result only describes the settings it ran with; editing clears it.
  const edited =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setTest(null);
    };
  const [saving, setSaving] = useState(false);
  const listId = useId();

  const draft: GatewayDraft = {
    preset,
    baseURL,
    model,
    vision,
    apiKey,
    ...(withLightModel ? { lightModel } : {}),
  };
  const chosen = gatewayPreset(preset);
  const needsKey = chosen?.needsKey ?? false;
  // The saved key stays with the gateway it was saved for (main enforces it).
  const keySaved = saved.hasApiKey && sameGateway(baseURL, saved.baseURL);
  const keyLeftBehind = saved.hasApiKey && !keySaved;

  // Most gateways list their models; offer them as suggestions.
  useEffect(() => {
    if (!baseURL.startsWith("http")) {
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void api
        .listModels({ baseURL, apiKey, preset })
        .then((found) => live && setModels(found));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [baseURL, apiKey, preset]);

  const runTest = async () => {
    setTest("running");
    setTest(await api.testGateway(draft));
  };

  const save = async () => {
    setSaving(true);
    await api.saveGateway(draft);
    setSaving(false);
    onSaved?.();
  };

  return (
    <div>
      <div className="grid grid-cols-3 gap-1.5">
        {GATEWAY_PRESETS.map((candidate) => (
          <button
            className={cx(
              "h-9 truncate rounded-xl px-2 text-[12.5px] transition",
              preset === candidate.id
                ? "bg-accent font-medium text-accent-fg"
                : "bg-surface text-fg hover:bg-surface-strong"
            )}
            key={candidate.id}
            onClick={() => {
              setPreset(candidate.id);
              if (candidate.baseURL) {
                edited(setBaseURL)(candidate.baseURL);
              }
            }}
            type="button"
          >
            {candidate.name}
          </button>
        ))}
      </div>

      <Field
        hint="Any endpoint that speaks the OpenAI Chat Completions API."
        label="Base URL"
      >
        {(id) => (
          <input
            className={`${inputClass} font-mono text-[12.5px]`}
            id={id}
            onChange={(event) => edited(setBaseURL)(event.target.value)}
            placeholder="https://your-gateway.example.com/v1"
            spellCheck={false}
            value={baseURL}
          />
        )}
      </Field>

      <Field
        hint={
          keyLeftBehind
            ? "The saved key stays with the gateway it was saved for. Add this gateway's key if it needs one."
            : "Stored in your macOS keychain. It never leaves this Mac except to call your gateway."
        }
        label={needsKey ? "API key" : "API key (optional)"}
      >
        {(id) => (
          <input
            className={`${inputClass} font-mono text-[12.5px]`}
            id={id}
            onChange={(event) => edited(setApiKey)(event.target.value)}
            placeholder={
              keySaved
                ? "•••••••• saved"
                : chosen?.keyHeader
                  ? `Your ${chosen.name} API key`
                  : "sk-…"
            }
            spellCheck={false}
            type="password"
            value={apiKey ?? ""}
          />
        )}
      </Field>

      <Field
        hint={
          models.length > 0
            ? `${models.length} ${models.length === 1 ? "model" : "models"} available from this gateway`
            : "The model ID, exactly as your gateway names it."
        }
        label="Model"
      >
        {(id) => (
          <>
            <input
              className={`${inputClass} font-mono text-[12.5px]`}
              id={id}
              list={listId}
              onChange={(event) => edited(setModel)(event.target.value)}
              placeholder={`e.g. ${chosen?.modelHint ?? "gpt-5.4-mini, anthropic/claude-sonnet-5.5"}`}
              spellCheck={false}
              value={model}
            />
            <datalist id={listId}>
              {models.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
          </>
        )}
      </Field>

      {withLightModel ? (
        <Field
          hint="For quick checks, like a CI Watcher's. Empty uses the model above."
          label="Light model (optional)"
        >
          {(id) => (
            <input
              className={`${inputClass} font-mono text-[12.5px]`}
              id={id}
              list={listId}
              onChange={(event) => setLightModel(event.target.value)}
              placeholder={model ? `Same as ${model}` : "Same as the model"}
              spellCheck={false}
              value={lightModel}
            />
          )}
        </Field>
      ) : null}

      <div className="bg-surface mt-4 flex items-center justify-between rounded-xl px-3.5 py-2.5">
        <div>
          <div className="text-[13.5px]">Model can see images</div>
          <div className="text-fg-3 text-[12px]">
            Lets bots look at screenshots of their screen.
          </div>
        </div>
        <Toggle
          checked={vision}
          label="Model can see images"
          onChange={setVision}
        />
      </div>

      <div className="mt-5 flex items-center gap-2">
        <Button
          disabled={!(baseURL && model) || test === "running"}
          onClick={() => void runTest()}
        >
          {test === "running" && <Loader2 className="animate-spin" size={14} />}
          Test connection
        </Button>
        <div className="min-w-0 flex-1 text-[12.5px]">
          {test && test !== "running" && test.ok && (
            <span className="text-success flex items-center gap-1">
              <Check size={14} /> Connected · replied “{test.reply}” in{" "}
              {test.ms} ms
            </span>
          )}
        </div>
        <Button
          disabled={!(baseURL && model) || saving}
          onClick={() => void save()}
          variant="primary"
        >
          {submitLabel}
        </Button>
      </div>
      {/* A failure gets a line of its own: what to check is worth reading whole. */}
      {test && test !== "running" && !test.ok && (
        <p className="bg-danger/10 text-danger mt-3 flex items-start gap-1.5 rounded-xl px-3 py-2 text-[12.5px]">
          <CircleAlert className="mt-px shrink-0" size={14} />
          <span className="selectable">{test.error}</span>
        </p>
      )}
    </div>
  );
}
