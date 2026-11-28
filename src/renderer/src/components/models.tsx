import {
  Check,
  ChevronsUpDown,
  CircleAlert,
  Cpu,
  Loader2,
  LogIn,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { confirmDialog } from "@/components/dialog";
import { GatewayForm } from "@/components/gateway-form";
import { Button, cx, Field, inputClass, Row, Segmented } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type {
  ProviderModel,
  ProviderStatus,
  SubscriptionId,
} from "@/shared/api";
import type { Detected } from "@/shared/first-run";
import { bestProvider, foundLine } from "@/shared/first-run";
import {
  describeModel,
  EFFORT_NAMES,
  lightModel,
  modelFor,
  modelTradeoff,
  PROVIDER_NAMES,
} from "@/shared/models";
import type {
  Bot,
  Effort,
  ModelRef,
  ProviderId,
  Settings,
} from "@/shared/types";
import { EFFORTS, PROVIDERS } from "@/shared/types";

// Where bots think: a Claude, ChatGPT or GitHub Copilot plan through the app on
// this Mac, or any OpenAI-compatible AI gateway. The team has a default; any
// bot can differ.

const ABOUT: Record<SubscriptionId, string> = {
  claude:
    "Uses Claude Code on this Mac as it's set up in your terminal: your Claude plan, or the gateway or cloud you gave it. No API key needed.",
  codex: "Uses Codex on this Mac with your ChatGPT plan. No API key needed.",
  copilot:
    "Uses GitHub Copilot CLI on this Mac with your Copilot plan. No API key needed.",
};

/** The app on this Mac each plan runs through. */
const APP_NAMES: Record<SubscriptionId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  copilot: "Copilot CLI",
};

const SIGN_IN: Record<
  SubscriptionId,
  () => Promise<{ ok: true } | { error: string }>
> = {
  claude: () => api.signInClaude(),
  codex: () => api.signInCodex(),
  copilot: () => api.signInCopilot(),
};

const CHOICES: { value: ProviderId; label: string }[] = [
  { value: "claude", label: PROVIDER_NAMES.claude },
  { value: "codex", label: PROVIDER_NAMES.codex },
  { value: "copilot", label: PROVIDER_NAMES.copilot },
  { value: "gateway", label: PROVIDER_NAMES.gateway },
];

/** Shown while Claude Code or Copilot signs in, in the Terminal window the app opened. */
const IN_TERMINAL = "Terminal is open. Sign in there, then come back here.";

/** The settings that make a plan and its model the team's default. */
function asTeamDefault(
  provider: SubscriptionId,
  choice: Settings[SubscriptionId]
): Partial<Pick<Settings, "provider" | SubscriptionId>> {
  switch (provider) {
    case "claude":
      return { provider, claude: choice };
    case "codex":
      return { provider, codex: choice };
    case "copilot":
      return { provider, copilot: choice };
  }
}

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

/**
 * Whether a subscription is usable, checked when shown (unless it was just
 * checked: `known`) and on request. A quiet recheck keeps showing the last
 * status until the new one is in.
 */
function useProviderStatus(
  provider: SubscriptionId | null,
  known?: ProviderStatus
) {
  const [status, setStatus] = useState<ProviderStatus | null>(known ?? null);
  // Only the latest check may report back.
  const latest = useRef(0);
  const check = useCallback(
    async (quiet: boolean) => {
      if (!provider) {
        return;
      }
      const ticket = ++latest.current;
      if (!quiet) {
        setStatus(null);
      }
      const next = await api.providerStatus(provider);
      if (ticket === latest.current) {
        setStatus(next);
      }
    },
    [provider]
  );
  useEffect(() => {
    if (!known) {
      void check(false);
    }
  }, [check, known]);
  return {
    status,
    recheck: () => void check(false),
    recheckQuietly: () => void check(true),
  };
}

const modelsOf = (status: ProviderStatus | null) =>
  status?.state === "ready" ? status.models : [];

const isEffort = (value: string): value is Effort =>
  EFFORTS.some((effort) => effort === value);

/** A model's effort choices, starting with "the model's default" (an empty ID). */
function effortChoices(model: ProviderModel) {
  const named = model.defaultEffort
    ? ` (${EFFORT_NAMES[model.defaultEffort]})`
    : "";
  return [
    { id: "", label: `Model's default${named}` },
    ...(model.efforts ?? []).map((effort) => ({
      id: effort,
      label: EFFORT_NAMES[effort],
    })),
  ];
}

/** The effort to keep after switching models: none when the new model doesn't take it. */
const keptEffort = (
  status: ProviderStatus | null,
  model: string,
  effort: Effort | undefined
) =>
  effort &&
  modelsOf(status)
    .find((option) => option.id === model)
    ?.efforts?.includes(effort)
    ? effort
    : undefined;

function StatusLine({
  status,
  name,
  hint,
}: {
  status: ProviderStatus | null;
  name: string;
  /** Replaces the status's own hint, e.g. while signing in elsewhere. */
  hint?: string;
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
        {status.state === "error"
          ? status.error
          : withCode(hint ?? status.hint)}
      </span>
    </span>
  );
}

/**
 * Set up the team's default: pick a provider, connect it, pick a model.
 * `detected` (onboarding's look at this Mac, null while it's looking) starts
 * on the best plan found and says what was found.
 */
export function ModelsSetup({
  submitLabel,
  onSaved,
  detected,
  withLightModel = false,
}: {
  submitLabel: string;
  onSaved?: (provider: ProviderId) => void;
  detected?: Detected | null;
  /** Also ask for the gateway's light model (Settings, not onboarding). */
  withLightModel?: boolean;
}) {
  const saved = useStore((state) => state.settings.provider);
  const [picked, setPicked] = useState<ProviderId | null>(null);
  const best = detected ? bestProvider(detected) : null;
  // Nothing is picked while onboarding is still looking, unless the human picks first.
  const provider = picked ?? (detected === undefined ? saved : best);
  const found =
    detected && best && provider === best ? foundLine(detected, best) : null;
  return (
    <div>
      <Segmented onChange={setPicked} options={CHOICES} value={provider} />
      {found ? (
        <p
          className="bg-surface text-fg mt-4 flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-[13px]"
          data-testid="found"
        >
          <Sparkles className="text-fg-2 mt-0.5 shrink-0" size={14} />
          {found}
        </p>
      ) : null}
      <div className="mt-5">
        {provider === null ? (
          <p className="text-fg-2 flex items-center gap-2 px-1 text-[13px]">
            <Loader2 className="animate-spin" size={14} /> Looking for Claude
            Code, Codex and Copilot CLI on this Mac…
          </p>
        ) : provider === "gateway" ? (
          <GatewayForm
            onSaved={async () => {
              await api.saveSettings({ provider: "gateway" });
              onSaved?.("gateway");
            }}
            submitLabel={submitLabel}
            withLightModel={withLightModel}
          />
        ) : (
          <SubscriptionSetup
            // What was found says it already.
            about={!found}
            key={provider}
            known={detected?.[provider]}
            onSaved={() => onSaved?.(provider)}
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
  about = true,
  known,
  submitLabel,
  onSaved,
}: {
  provider: SubscriptionId;
  /** Whether to say what the plan runs through. */
  about?: boolean;
  /** Its status, when it was just checked. */
  known?: ProviderStatus;
  submitLabel: string;
  onSaved?: () => void;
}) {
  const saved = useStore((state) => state.settings[provider]);
  const { status, recheck, recheckQuietly } = useProviderStatus(
    provider,
    known
  );
  const [model, setModel] = useState(saved.model);
  const [effort, setEffort] = useState(saved.effort);
  const [signingIn, setSigningIn] = useState(false);
  const [inTerminal, setInTerminal] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const signedOut = status?.state === "signed-out";
  const chosen = modelsOf(status).find((option) => option.id === model);
  // Codex signs in in the browser and says when it's done; the others in Terminal.
  const viaTerminal = provider !== "codex";

  // Coming back to the app from Terminal is the cue to look again.
  useEffect(() => {
    if (!(viaTerminal && signedOut)) {
      return;
    }
    window.addEventListener("focus", recheckQuietly);
    return () => window.removeEventListener("focus", recheckQuietly);
  }, [viaTerminal, signedOut, recheckQuietly]);

  const signIn = async () => {
    setSigningIn(true);
    setAccountError(null);
    const result = await SIGN_IN[provider]();
    setSigningIn(false);
    if ("error" in result) {
      setAccountError(result.error);
    } else if (viaTerminal) {
      setInTerminal(true);
      return;
    }
    recheck();
  };

  const signOut = async () => {
    const confirmed = await confirmDialog({
      title: "Sign out of ChatGPT?",
      message:
        "Bots that think with ChatGPT stop until you sign in again, with this account or another.",
      confirmLabel: "Sign Out",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    setAccountError(null);
    const result = await api.signOutCodex();
    if ("error" in result) {
      setAccountError(result.error);
    }
    recheck();
  };

  const save = async () => {
    setSaving(true);
    await api.saveSettings(asTeamDefault(provider, { model, effort }));
    setSaving(false);
    onSaved?.();
  };

  return (
    <div>
      {about ? (
        <p className="text-fg-2 mb-3 px-1 text-[13px] text-pretty">
          {ABOUT[provider]}
        </p>
      ) : null}
      <div className="bg-surface flex min-h-12 items-center gap-3 rounded-xl px-3.5 py-2.5 text-[13px]">
        <div className="min-w-0 flex-1">
          <StatusLine
            hint={inTerminal ? IN_TERMINAL : undefined}
            name={APP_NAMES[provider]}
            status={status}
          />
        </div>
        {signedOut ? (
          <Button
            disabled={signingIn}
            onClick={() => void signIn()}
            size="sm"
            variant="primary"
          >
            {signingIn && provider === "codex" ? (
              <Loader2 className="animate-spin" size={13} />
            ) : null}
            {viaTerminal
              ? "Sign in"
              : signingIn
                ? "Waiting for ChatGPT…"
                : "Sign in with ChatGPT"}
          </Button>
        ) : null}
        {provider === "codex" && status?.state === "ready" ? (
          <Button onClick={() => void signOut()} size="sm" variant="ghost">
            Sign out
          </Button>
        ) : null}
        {status && status.state !== "ready" && !signedOut ? (
          <Button onClick={recheck} size="sm">
            Check again
          </Button>
        ) : null}
      </div>
      {accountError ? (
        <p className="text-danger selectable mt-2 px-1 text-[12.5px]">
          {accountError}
        </p>
      ) : null}

      {status?.state === "ready" ? (
        <div className="mt-4">
          <Field
            hint={[
              chosen ? modelTradeoff(provider, chosen) : null,
              "Bots use this unless you pick another for one of them.",
            ]
              .filter(Boolean)
              .join(" ")}
            label="Model"
          >
            {(id) => (
              <ChoiceSelect
                choices={modelsOf(status)}
                id={id}
                onChange={(next) => {
                  setModel(next);
                  setEffort(keptEffort(status, next, effort));
                }}
                value={model}
              />
            )}
          </Field>
          {chosen?.efforts?.length ? (
            <Field
              hint="Higher effort thinks longer before answering and uses more of your plan."
              label="Effort"
            >
              {(id) => (
                <ChoiceSelect
                  choices={effortChoices(chosen)}
                  id={id}
                  onChange={(next) =>
                    setEffort(isEffort(next) ? next : undefined)
                  }
                  value={effort ?? ""}
                />
              )}
            </Field>
          ) : null}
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

/**
 * A native select over choices such as a provider's models, keeping a saved ID
 * that isn't listed (yet). `inline` is the borderless, right-aligned kind in
 * detail rows, with its chevron where the rows' chevrons sit.
 */
export function ChoiceSelect({
  choices,
  value,
  onChange,
  inline = false,
  id,
  label,
}: {
  choices: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
  inline?: boolean;
  id?: string;
  label?: string;
}) {
  const listed = choices.some((choice) => choice.id === value);
  return (
    <span className="relative flex min-w-0 items-center">
      <select
        aria-label={label}
        className={cx(
          "min-w-0 truncate appearance-none",
          inline
            ? "text-fg-2 bg-transparent pr-6 text-right text-[13px] outline-none"
            : `${inputClass} pr-8`
        )}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        // A long choice is cut short in a row, so hovering shows all of it.
        title={choices.find((choice) => choice.id === value)?.label}
        value={value}
      >
        {listed ? null : <option value={value}>{value || "Default"}</option>}
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
      <ChevronsUpDown
        className={cx(
          "text-fg-3 pointer-events-none absolute",
          inline ? "right-px" : "right-2.5"
        )}
        size={14}
      />
    </span>
  );
}

/**
 * What a bot's routines think with, in words: its own model, and the light
 * one its quick checks use (see lightModel). Asking the plan for its models
 * takes a moment, so it's only asked once `light` is chosen; null until then.
 */
export function useRoutineModels(bot: Bot, light: boolean) {
  const settings = useStore((state) => state.settings);
  const main = modelFor(settings, bot);
  const subscription = main.provider === "gateway" ? null : main.provider;
  const { status } = useProviderStatus(light ? subscription : null);
  if (subscription && !status) {
    return { main: describeModel(main), light: null };
  }
  const models = modelsOf(status);
  const quick = lightModel(main, settings, subscription ? models : null);
  const name =
    models.find((option) => option.id === quick.model)?.label ??
    (quick.model || "the default model");
  return {
    main: describeModel(main),
    light: quick.effort ? `${name} at low effort` : name,
    /** A gateway without a light model of its own uses the main one. */
    sameAsMain: main.provider === "gateway" && quick.model === main.model,
  };
}

const isProvider = (value: string): value is ProviderId =>
  PROVIDERS.some((provider) => provider === value);

/** A bot's own model, in its details: the team default, or any provider, model and effort. */
export function BotModelRows({ bot }: { bot: Bot }) {
  const settings = useStore((state) => state.settings);
  const own = bot.model;
  const save = (model: ModelRef | undefined) =>
    void api.updateBot(bot.id, { model });
  return (
    <>
      <Row>
        <Cpu className="text-fg-2 shrink-0" size={16} />
        <span className="shrink-0">Thinks with</span>
        <span className="flex min-w-0 flex-1 justify-end">
          <ChoiceSelect
            choices={[
              {
                id: "default",
                label: `Team default (${describeModel(modelFor(settings))})`,
              },
              ...CHOICES.map(({ value, label }) => ({ id: value, label })),
            ]}
            inline
            label="Thinks with"
            onChange={(choice) =>
              save(
                isProvider(choice)
                  ? choice === "gateway"
                    ? { provider: choice, model: settings.gateway.model }
                    : { provider: choice, ...settings[choice] }
                  : undefined
              )
            }
            value={own?.provider ?? "default"}
          />
        </span>
      </Row>
      {own ? <BotModelRow model={own} onSave={save} /> : null}
    </>
  );
}

function BotModelRow({
  model,
  onSave,
}: {
  model: ModelRef;
  onSave: (model: ModelRef) => void;
}) {
  const subscription = model.provider === "gateway" ? null : model.provider;
  const { status } = useProviderStatus(subscription);
  const chosen = modelsOf(status).find((option) => option.id === model.model);
  if (!subscription) {
    return (
      <Row>
        <span className="w-4 shrink-0" />
        <span className="shrink-0">Model</span>
        <GatewayModelInput
          model={model.model}
          onSave={(next) => onSave({ ...model, model: next })}
        />
      </Row>
    );
  }
  if (status?.state !== "ready") {
    return (
      <Row>
        <span className="w-4 shrink-0" />
        <span className="shrink-0">Model</span>
        <span className="text-fg-3 min-w-0 flex-1 truncate text-right text-[12.5px]">
          {status ? "Set it up in Settings → Models" : "Checking…"}
        </span>
      </Row>
    );
  }
  return (
    <>
      <Row>
        <span className="w-4 shrink-0" />
        <span className="shrink-0">Model</span>
        <span className="flex min-w-0 flex-1 justify-end">
          <ChoiceSelect
            choices={modelsOf(status)}
            inline
            label="Model"
            onChange={(next) =>
              onSave({
                ...model,
                model: next,
                effort: keptEffort(status, next, model.effort),
              })
            }
            value={model.model}
          />
        </span>
      </Row>
      {chosen?.efforts?.length ? (
        <Row>
          <span className="w-4 shrink-0" />
          <span className="shrink-0">Effort</span>
          <span className="flex min-w-0 flex-1 justify-end">
            <ChoiceSelect
              choices={effortChoices(chosen)}
              inline
              label="Effort"
              onChange={(next) =>
                onSave({ ...model, effort: isEffort(next) ? next : undefined })
              }
              value={model.effort ?? ""}
            />
          </span>
        </Row>
      ) : null}
    </>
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
