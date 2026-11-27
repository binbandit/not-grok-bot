import { ArrowUp } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { MarkGlyph } from "@/components/mark";
import { cx, Group, IconButton, Row, Toggle } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type { ProviderStatus, SubscriptionId } from "@/shared/api";
import { PROVIDER_NAMES } from "@/shared/models";
import type {
  PlanState,
  PlansInfo,
  SittingOut,
  UsageTotals,
} from "@/shared/plans";
import {
  premiumRequestsReset,
  summarizeUsage,
  teamOrder,
  untilWhen,
  whenItResets,
} from "@/shared/plans";
import type { ProviderId, Settings } from "@/shared/types";

// Settings → Models, under the team's default: who takes a turn when a plan
// runs out, and what the team used today. Everything here is counted on this Mac.

/** The order providers are listed in when they aren't in the team's order. */
const LISTED: ProviderId[] = ["claude", "codex", "copilot", "gateway"];
const SUBSCRIPTIONS: SubscriptionId[] = ["claude", "codex", "copilot"];
/** Today's numbers stay fresh while Settings is open. */
const REFRESH_MS = 30_000;
/** Projects listed under Today before the rest fold into one line. */
const SHOWN_PROJECTS = 4;
const BUSIEST_BOTS = 3;

export const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${compact.format(count)} ${count === 1 ? one : many}`;

/** "12 turns · 1.2M tokens · 3 premium requests"; empty when nothing was used (only refused). */
function describeUsage(totals: UsageTotals) {
  const tokens = totals.inputTokens + totals.outputTokens;
  return [
    totals.turns > 0 ? plural(totals.turns, "turn") : null,
    tokens > 0 ? plural(tokens, "token") : null,
    totals.premiumRequests > 0
      ? plural(totals.premiumRequests, "premium request")
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Why a provider is sitting out, briefly. */
function describeOut(out: SittingOut, now: Date) {
  const until = out.known
    ? ` until ${untilWhen(new Date(out.until), now)}`
    : "";
  switch (out.refusal) {
    case "plan-limit":
      return `Limit reached${until}`;
    case "busy":
      return `Busy${until}`;
    case "signed-out":
      return "Signed out";
  }
}

/** When the plan's limits next reset, as known: its window, or Copilot's monthly requests. */
function describeReset(
  provider: ProviderId,
  plan: PlanState | undefined,
  now: Date
) {
  if (plan?.window) {
    const used =
      plan.window.usedPercent === null
        ? ""
        : `${Math.round(plan.window.usedPercent)}% used · `;
    return `${used}Resets ${whenItResets(new Date(plan.window.resetsAt), now)}`;
  }
  return provider === "copilot"
    ? `Premium requests reset ${whenItResets(premiumRequestsReset(now), now)}`
    : null;
}

/** Whether a provider can take turns: signed in, or a gateway with a model. */
function setUpState(
  provider: ProviderId,
  settings: Settings,
  statuses: Partial<Record<SubscriptionId, ProviderStatus>>
): "ready" | "checking" | string {
  if (provider === "gateway") {
    return settings.gateway.baseURL && settings.gateway.model
      ? "ready"
      : "Not set up";
  }
  const status = statuses[provider];
  switch (status?.state) {
    case undefined:
      return "checking";
    case "ready":
      return "ready";
    case "signed-out":
      return "Not signed in";
    case "missing":
      return "Not on this Mac";
    case "error":
      return "Couldn't check";
  }
}

/** Each plan's status, checked when shown and again when the window comes back (after a sign-in in Terminal). */
function useStatuses() {
  const [statuses, setStatuses] = useState<
    Partial<Record<SubscriptionId, ProviderStatus>>
  >({});
  const check = useCallback(() => {
    for (const provider of SUBSCRIPTIONS) {
      void api
        .providerStatus(provider)
        .then((status) =>
          setStatuses((known) => ({ ...known, [provider]: status }))
        );
    }
  }, []);
  useEffect(() => {
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [check]);
  return statuses;
}

function usePlansInfo() {
  const [info, setInfo] = useState<PlansInfo | null>(null);
  useEffect(() => {
    const load = () => void api.plans().then(setInfo);
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, []);
  return info;
}

/** The order number of a provider that takes turns. */
function Rank({ rank }: { rank: number | null }) {
  return (
    <span
      className={cx(
        "flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums",
        rank === null ? "" : "bg-surface-strong text-fg-2"
      )}
    >
      {rank}
    </span>
  );
}

export function TeamPlans() {
  const settings = useStore((state) => state.settings);
  const statuses = useStatuses();
  const info = usePlansInfo();
  const now = new Date();
  const order = teamOrder(settings);
  const rest = LISTED.filter((provider) => !order.includes(provider));
  const usage = summarizeUsage(info?.usage ?? []);
  const usageOf = (provider: ProviderId) =>
    usage.providers.find(({ key }) => key === provider);

  const fallback = order.slice(1);
  const saveFallback = (next: ProviderId[]) =>
    void api.saveSettings({ fallback: next });

  return (
    <>
      <div data-testid="plan-order">
        <Group
          caption="When a plan hits its limit, is busy or is signed out, the next one on takes over until it's back, and the chat says so. Bots with a model of their own switch only between these."
          title="When a plan runs out"
        >
          {[...order, ...rest].map((provider) => {
            const rank = order.indexOf(provider);
            const inOrder = rank >= 0;
            const state = setUpState(provider, settings, statuses);
            const plan = info?.plans[provider];
            const today = usageOf(provider);
            const name = PROVIDER_NAMES[provider];
            const details = [
              (today && describeUsage(today)) || null,
              state === "ready" || state === "checking" ? null : state,
              // A provider sitting out already says when it's back.
              plan?.out ? null : describeReset(provider, plan, now),
            ].filter((part) => part !== null);
            return (
              <Row data-testid="plan" key={provider}>
                <Rank rank={inOrder ? rank + 1 : null} />
                <span className="min-w-0 flex-1">
                  <span className="block">{name}</span>
                  <span
                    className="text-fg-3 block truncate text-[12px]"
                    data-testid="plan-detail"
                  >
                    {plan?.out ? (
                      <span className="text-danger">
                        {describeOut(plan.out, now)}
                      </span>
                    ) : null}
                    {plan?.out && details.length > 0 ? " · " : null}
                    {details.join(" · ") ||
                      (plan?.out ? null : "Nothing today")}
                  </span>
                </span>
                {rank === 0 ? (
                  <span className="text-fg-3 shrink-0 text-[12.5px]">
                    Team default
                  </span>
                ) : null}
                {rank > 1 ? (
                  <IconButton
                    className="text-fg-2 size-7"
                    label={`Try ${name} sooner`}
                    onClick={() => {
                      const sooner = fallback.filter(
                        (other) => other !== provider
                      );
                      // `rank` counts the team default, so one place sooner in the fallbacks is rank - 2.
                      sooner.splice(rank - 2, 0, provider);
                      saveFallback(sooner);
                    }}
                  >
                    <ArrowUp size={14} />
                  </IconButton>
                ) : null}
                {rank !== 0 && (inOrder || state === "ready") ? (
                  <Toggle
                    checked={inOrder}
                    label={`${name} takes over`}
                    onChange={(on) =>
                      saveFallback(
                        on
                          ? [...fallback, provider]
                          : fallback.filter((other) => other !== provider)
                      )
                    }
                  />
                ) : null}
              </Row>
            );
          })}
        </Group>
      </div>
      {usage.total.turns > 0 ? <Today usage={usage} /> : null}
    </>
  );
}

/** Today's usage by project and the busiest bots, compactly. */
function Today({ usage }: { usage: ReturnType<typeof summarizeUsage> }) {
  const projects = useStore((state) => state.projects);
  const bots = useStore((state) => state.bots);
  const formerBots = useStore((state) => state.formerBots);
  const shown = usage.projects.slice(0, SHOWN_PROJECTS);
  const folded = usage.projects.slice(SHOWN_PROJECTS);
  const busiest = usage.bots
    .slice(0, BUSIEST_BOTS)
    .flatMap(({ key, turns }) => {
      const bot =
        bots.find(({ id }) => id === key) ??
        formerBots.find(({ id }) => id === key);
      return bot ? [{ bot, turns }] : [];
    });
  return (
    <Group caption="Counted on this Mac. Nothing leaves it." title="Today">
      <Row>
        <span className="flex-1">All bots</span>
        <span className="text-fg-2 text-[12.5px]">
          {describeUsage(usage.total)}
        </span>
      </Row>
      {projects.length > 0
        ? shown.map(({ key, ...totals }) => (
            <Row key={key ?? "none"}>
              <span className="min-w-0 flex-1 truncate">
                {key === null
                  ? "Outside projects"
                  : (projects.find(({ id }) => id === key)?.name ??
                    "A removed project")}
              </span>
              <span className="text-fg-2 text-[12.5px]">
                {describeUsage(totals)}
              </span>
            </Row>
          ))
        : null}
      {projects.length > 0 && folded.length > 0 ? (
        <Row>
          <span className="text-fg-2 flex-1">
            {plural(folded.length, "more project")}
          </span>
          <span className="text-fg-2 text-[12.5px]">
            {plural(
              folded.reduce((sum, { turns }) => sum + turns, 0),
              "turn"
            )}
          </span>
        </Row>
      ) : null}
      {busiest.length > 1 ? (
        <Row>
          <span className="shrink-0">Busiest</span>
          <span className="text-fg-2 flex min-w-0 flex-1 items-center justify-end gap-3 text-[12.5px]">
            {busiest.map(({ bot, turns }) => (
              <span className="flex min-w-0 items-center gap-1.5" key={bot.id}>
                <MarkGlyph mark={bot.mark} size={14} />
                <span className="truncate">{bot.name}</span>
                <span className="text-fg-3 tabular-nums">{turns}</span>
              </span>
            ))}
          </span>
        </Row>
      ) : null}
    </Group>
  );
}
