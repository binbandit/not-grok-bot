import { Hourglass } from "lucide-react";
import { useEffect, useState } from "react";
import { ChoiceSelect } from "@/components/models";
import { compact, plural } from "@/components/plans";
import { Group, Row } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type { BotUsage } from "@/shared/background-work";
import { BACKGROUND_CAPS, describeHold } from "@/shared/background-work";
import type { UsageTotals } from "@/shared/plans";
import type { Bot } from "@/shared/types";

// A bot's day in its details: what it used today and its background work
// (whether it's waiting, and its daily cap). Each routine's runs show on its
// own row (describeRuns). Counted on this Mac, like Settings → Models.

/** Numbers stay fresh while the details are open. */
const REFRESH_MS = 30_000;
const NO_CAP = "none";

/** Fetches a bot's usage now, every little while, when the window comes back, and when the bot starts or stops a turn. */
export function useBotUsage(bot: Bot) {
  const [usage, setUsage] = useState<BotUsage | null>(null);
  const working = useStore((state) =>
    Object.values(state.working).some((ids) => ids.includes(bot.id))
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a turn starting or ending, or a new cap, is worth a fresh look.
  useEffect(() => {
    const load = () => void api.botUsage(bot.id).then(setUsage);
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [bot.id, bot.backgroundCap, working]);
  // A hold says when it ends, so the details catch it then.
  const retryAt = usage?.hold?.retryAt;
  useEffect(() => {
    if (retryAt === undefined) {
      return;
    }
    const timer = setTimeout(
      () => void api.botUsage(bot.id).then(setUsage),
      Math.max(0, retryAt - Date.now()) + 1000
    );
    return () => clearTimeout(timer);
  }, [bot.id, retryAt]);
  return usage;
}

/** A routine's runs today, for its row: "Ran 14 times today · 120K tokens", or null when it hasn't run. */
export function describeRuns(totals: UsageTotals | undefined) {
  if (!totals || totals.turns === 0) {
    return null;
  }
  const tokens = totals.inputTokens + totals.outputTokens;
  const runs =
    totals.turns === 1 ? "Ran once today" : `Ran ${totals.turns} times today`;
  return tokens > 0 ? `${runs} · ${plural(tokens, "token")}` : runs;
}

/** A label and its number, right-aligned like the rest of the details. */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Row>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-fg-2 shrink-0 text-[12.5px] tabular-nums">
        {value}
      </span>
    </Row>
  );
}

/** The bot's totals today, then its background work: whether it waits, and its daily cap. */
export function BotUsageGroups({
  bot,
  usage,
}: {
  bot: Bot;
  usage: BotUsage | null;
}) {
  if (!usage) {
    return null;
  }
  const { today, hold } = usage;
  const tokens = today.inputTokens + today.outputTokens;
  const cap = bot.backgroundCap;
  const caps = [
    ...BACKGROUND_CAPS,
    ...(cap === undefined || BACKGROUND_CAPS.some((n) => n === cap)
      ? []
      : [cap]),
  ].sort((a, b) => a - b);
  // A task bot is temporary, so its cap isn't the human's to manage.
  const capped = !bot.task;

  return (
    // Its own margin, since a wrapper keeps the first group's from applying.
    <div className="mt-5" data-testid="bot-usage">
      <Group title="Today">
        {today.turns === 0 && tokens === 0 ? (
          <Row className="text-fg-3 justify-center">Nothing yet today</Row>
        ) : (
          <>
            <Stat label="Turns" value={compact.format(today.turns)} />
            {tokens > 0 ? (
              <Stat label="Tokens" value={compact.format(tokens)} />
            ) : null}
            {today.premiumRequests > 0 ? (
              <Stat
                label="Premium requests"
                value={compact.format(today.premiumRequests)}
              />
            ) : null}
          </>
        )}
      </Group>

      {hold || capped ? (
        <Group
          caption="Routines and teammates' work wait for this bot's own plan instead of using another, and stop at the daily limit. What you send always goes through."
          title="Background work"
        >
          {hold ? (
            <Row data-testid="background-hold">
              <Hourglass className="text-fg-2 shrink-0" size={16} />
              <span className="min-w-0 flex-1">{describeHold(hold)}</span>
            </Row>
          ) : null}
          {capped ? (
            <Row>
              <span className="shrink-0">Daily limit</span>
              <span className="flex min-w-0 flex-1 justify-end">
                <ChoiceSelect
                  choices={[
                    { id: NO_CAP, label: "No limit" },
                    ...caps.map((n) => ({
                      id: String(n),
                      label: `${n.toLocaleString()} turn${n === 1 ? "" : "s"}`,
                    })),
                  ]}
                  inline
                  label="Daily limit"
                  onChange={(choice) =>
                    void api.updateBot(bot.id, {
                      backgroundCap:
                        choice === NO_CAP ? undefined : Number(choice),
                    })
                  }
                  value={cap === undefined ? NO_CAP : String(cap)}
                />
              </span>
            </Row>
          ) : null}
        </Group>
      ) : null}
    </div>
  );
}
