import {
  Check,
  ChevronsUpDown,
  CircleAlert,
  Cpu,
  Loader2,
  LogIn,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { GatewayForm } from "@/components/gateway-form";
import { Button, cx, Field, inputClass, Row, Segmented } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type {
  ProviderModel,
  ProviderStatus,
  SubscriptionId,
} from "@/shared/api";
import { describeModel, modelFor, PROVIDER_NAMES } from "@/shared/models";
import type { Bot, ModelRef, ProviderId } from "@/shared/types";
import { PROVIDERS } from "@/shared/types";

// Where bots think: a Claude or ChatGPT plan through the app on this Mac, or
// any OpenAI-compatible AI gateway. The team has a default; any bot can differ.

const ABOUT: Record<SubscriptionId, string> = {
  claude:
    "Uses Claude Code on this Mac and the Claude plan it's signed in with. No API key needed.",
  codex: "Uses Codex on this Mac with your ChatGPT plan. No API key needed.",
};

const CHOICES: { value: ProviderId; label: string }[] = [
  { value: "claude", label: PROVIDER_NAMES.claude },
  { value: "codex", label: PROVIDER_NAMES.codex },
  { value: "gateway", label: PROVIDER_NAMES.gateway },
];

/** Codex's default model follows Codex; an empty ID means "whatever Codex picks". */
const CODEX_DEFAULT: ProviderModel = { id: "", label: "Codex's default" };

/** Renders `like this` in a hint as code. */
function withCode(text: string): ReactNode {
  let offset = 0;
  return text.split("`").map((part, index) => {
    // Where the part starts in the text: a stable key for it.
    const at = offset;
    offset += part.length + 1;
    return index % 2 === 1 ? (
      <code
        className="bg-surface-strong rounded px-1 font-mono text-[12px]"
        key={at}
      >
        {part}
      </code>
    ) : (
      part
    );
  });
}

/** Whether a subscription is usable, checked when shown and on request. */
function useProviderStatus(provider: SubscriptionId | null) {
  const [status, setStatus] = useState<ProviderStatus | null>(null);
  // Only the latest check may report back.
  const latest = useRef(0);
  const check = useCallback(async () => {
    if (!provider) {
      return;
    }
    const ticket = ++latest.current;
    setStatus(null);
    const next = await api.providerStatus(provider);
    if (ticket === latest.current) {
      setStatus(next);
    }
  }, [provider]);
  useEffect(() => {
    void check();
  }, [check]);
  return { status, recheck: () => void check() };
}

const modelsOf = (provider: SubscriptionId, status: ProviderStatus | null) => {
  const models = status?.state === "ready" ? status.models : [];
  return provider === "codex" ? [CODEX_DEFAULT, ...models] : models;
};

function StatusLine({
  status,
  name,
}: {
  status: ProviderStatus | null;
  name: string;
}) {
  if (!status) {
    return (
      <span className="text-fg-2 flex items-center gap-2">
        <Loader2 className="animate-spin" size={14} /> Checking {name}…
      </span>
    );
  }
  if (status.state === "ready") {
    return (
      <span className="text-success flex min-w-0 items-center gap-2">
        <Check className="shrink-0" size={14} />
        <span className="truncate">
          Signed in{status.account ? ` · ${status.account}` : ""}
        </span>
      </span>
    );
  }
  const Icon = status.state === "signed-out" ? LogIn : CircleAlert;
  return (
    <span className="text-fg-2 flex items-start gap-2">
      <Icon
        className={cx(
          "mt-0.5 shrink-0",
          status.state === "signed-out" ? "text-fg-3" : "text-danger"
        )}
        size={14}
      />
      <span className="selectable">
        {status.state === "error" ? status.error : withCode(status.hint)}
      </span>
    </span>
  );
}

/** Set up the team's default: pick a provider, connect it, pick a model. */
export function ModelsSetup({
  submitLabel,
  onSaved,
}: {
  submitLabel: string;
  onSaved?: () => void;
}) {
  const saved = useStore((state) => state.settings.provider);
  const [provider, setProvider] = useState<ProviderId>(saved);
  return (
    <div>
      <Segmented onChange={setProvider} options={CHOICES} value={provider} />
      <div className="mt-5">
        {provider === "gateway" ? (
          <GatewayForm
            onSaved={async () => {
              await api.saveSettings({ provider: "gateway" });
              onSaved?.();
            }}
            submitLabel={submitLabel}
          />
        ) : (
          <SubscriptionSetup
            key={provider}
            onSaved={onSaved}
            provider={provider}
            submitLabel={submitLabel}
          />
        )}
      </div>
    </div>
  );
}

function SubscriptionSetup({
  provider,
  submitLabel,
  onSaved,
}: {
  provider: SubscriptionId;
  submitLabel: string;
  onSaved?: () => void;
}) {
  const savedModel = useStore((state) => state.settings[provider].model);
  const { status, recheck } = useProviderStatus(provider);
  const [model, setModel] = useState(savedModel);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const signIn = async () => {
    setSigningIn(true);
    setSignInError(null);
    const result = await api.signInCodex();
    setSigningIn(false);
    if ("error" in result) {
      setSignInError(result.error);
    }
    recheck();
  };

  const save = async () => {
    setSaving(true);
    await api.saveSettings(
      provider === "claude"
        ? { provider, claude: { model } }
        : { provider, codex: { model } }
    );
    setSaving(false);
    onSaved?.();
  };

  return (
    <div>
      <p className="text-fg-2 px-1 text-[13px]">{ABOUT[provider]}</p>
      <div className="bg-surface mt-3 flex min-h-12 items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13px]">
        <div className="min-w-0 flex-1">
          <StatusLine
            name={provider === "claude" ? "Claude Code" : "Codex"}
            status={status}
          />
        </div>
        {provider === "codex" && status?.state === "signed-out" ? (
          <Button
            disabled={signingIn}
            onClick={() => void signIn()}
            size="sm"
            variant="primary"
          >
            {signingIn ? <Loader2 className="animate-spin" size={13} /> : null}
            {signingIn ? "Waiting for ChatGPT…" : "Sign in with ChatGPT"}
          </Button>
        ) : null}
        {status &&
        status.state !== "ready" &&
        !(provider === "codex" && status.state === "signed-out") ? (
          <Button onClick={recheck} size="sm">
            Check again
          </Button>
        ) : null}
      </div>
      {signInError ? (
        <p className="text-danger selectable mt-2 px-1 text-[12.5px]">
          {signInError}
        </p>
      ) : null}

      {status?.state === "ready" ? (
        <div className="mt-4">
          <Field
            hint="Bots use this unless you pick another for one of them."
            label="Model"
          >
            {(id) => (
              <ModelSelect
                className={inputClass}
                id={id}
                models={modelsOf(provider, status)}
                onChange={setModel}
                value={model}
              />
            )}
          </Field>
        </div>
      ) : null}

      <div className="mt-5 flex justify-end">
        <Button
          disabled={status?.state !== "ready" || saving}
          onClick={() => void save()}
          variant="primary"
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}

/** A native select over a provider's models, keeping a saved ID that isn't listed (yet). */
function ModelSelect({
  models,
  value,
  onChange,
  className,
  id,
  label,
}: {
  models: ProviderModel[];
  value: string;
  onChange: (model: string) => void;
  className?: string;
  id?: string;
  label?: string;
}) {
  const listed = models.some((model) => model.id === value);
  return (
    <span className="relative flex min-w-0 items-center">
      <select
        aria-label={label}
        className={cx("min-w-0 appearance-none pr-8", className)}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {listed ? null : <option value={value}>{value || "Default"}</option>}
        {models.map((model) => (
          <option key={model.id} value={model.id}>
            {model.label}
          </option>
        ))}
      </select>
      <ChevronsUpDown
        className="text-fg-3 pointer-events-none absolute right-2.5"
        size={14}
      />
    </span>
  );
}

const isProvider = (value: string): value is ProviderId =>
  PROVIDERS.some((provider) => provider === value);

/** A bot's own model, in its details: the team default, or any provider and model. */
export function BotModelRows({ bot }: { bot: Bot }) {
  const settings = useStore((state) => state.settings);
  const own = bot.model;
  const save = (model: ModelRef | undefined) =>
    void api.updateBot(bot.id, { model });
  return (
    <>
      <Row>
        <Cpu className="text-fg-2" size={16} />
        <span className="shrink-0">Thinks with</span>
        <span className="min-w-0 flex-1" />
        <ModelSelect
          className="text-fg-2 bg-transparent text-right text-[13px] outline-none"
          label="Thinks with"
          models={[
            {
              id: "default",
              label: `Team default (${describeModel(modelFor(settings))})`,
            },
            ...CHOICES.map(({ value, label }) => ({ id: value, label })),
          ]}
          onChange={(choice) =>
            save(
              isProvider(choice)
                ? { provider: choice, model: settings[choice].model }
                : undefined
            )
          }
          value={own?.provider ?? "default"}
        />
      </Row>
      {own ? <BotModelRow bot={bot} model={own} onSave={save} /> : null}
    </>
  );
}

function BotModelRow({
  model,
  onSave,
}: {
  bot: Bot;
  model: ModelRef;
  onSave: (model: ModelRef) => void;
}) {
  const subscription = model.provider === "gateway" ? null : model.provider;
  const { status } = useProviderStatus(subscription);
  return (
    <Row>
      <span className="w-4 shrink-0" />
      <span className="shrink-0">Model</span>
      {subscription ? (
        status?.state === "ready" ? (
          <>
            <span className="min-w-0 flex-1" />
            <ModelSelect
              className="text-fg-2 bg-transparent text-right text-[13px] outline-none"
              label="Model"
              models={modelsOf(subscription, status)}
              onChange={(next) => onSave({ ...model, model: next })}
              value={model.model}
            />
          </>
        ) : (
          <span className="text-fg-3 min-w-0 flex-1 truncate text-right text-[12.5px]">
            {status ? "Set it up in Settings → Models" : "Checking…"}
          </span>
        )
      ) : (
        <GatewayModelInput
          model={model.model}
          onSave={(next) => onSave({ ...model, model: next })}
        />
      )}
    </Row>
  );
}

/** A gateway model ID, suggested from what the gateway lists. */
function GatewayModelInput({
  model,
  onSave,
}: {
  model: string;
  onSave: (model: string) => void;
}) {
  const gateway = useStore((state) => state.settings.gateway);
  const [value, setValue] = useState(model);
  const [models, setModels] = useState<string[]>([]);
  const listId = useId();
  useEffect(() => setValue(model), [model]);
  useEffect(() => {
    void api
      .listModels({ baseURL: gateway.baseURL, preset: gateway.preset })
      .then(setModels);
  }, [gateway.baseURL, gateway.preset]);
  return (
    <>
      <input
        aria-label="Model"
        className="selectable placeholder:text-fg-3 min-w-0 flex-1 bg-transparent text-right font-mono text-[12.5px] outline-none"
        list={listId}
        onBlur={() => value.trim() !== model && onSave(value.trim())}
        onChange={(event) => setValue(event.target.value)}
        placeholder={gateway.model ? `Default (${gateway.model})` : "Default"}
        spellCheck={false}
        value={value}
      />
      <datalist id={listId}>
        {models.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
    </>
  );
}
