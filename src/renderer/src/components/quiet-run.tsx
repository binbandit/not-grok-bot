import { AlarmClock, ChevronDown } from "lucide-react";
import { useState } from "react";
import { EVENT_ICONS } from "@/components/messages";
import { cx } from "@/components/ui";
import type { EventItem, QuietRun } from "@/shared/types";

/**
 * The one faint line a routine run leaves when it found nothing new, like
 * "Checked CI at 3:40 PM, nothing new". What it did folds away underneath.
 */
export function QuietRunLine({
  item,
  run,
}: {
  item: EventItem;
  run: QuietRun;
}) {
  const [open, setOpen] = useState(false);
  const folded = run.steps.length > 0;
  return (
    <div className="flex flex-col items-center py-1" data-quiet-run>
      <button
        className={cx(
          "flex max-w-[80%] items-center gap-1.5 text-[12px] text-fg-3",
          folded && "hover:text-fg-2"
        )}
        disabled={!folded}
        onClick={() => setOpen(!open)}
        type="button"
      >
        <AlarmClock className="shrink-0" size={13} />
        <span className="truncate">{item.text}</span>
        {folded ? (
          <ChevronDown
            className={cx("shrink-0 transition", open && "rotate-180")}
            size={12}
          />
        ) : null}
      </button>
      {open ? (
        <div className="animate-rise mt-1 flex max-w-[70%] flex-col items-center gap-0.5">
          {run.steps.map((step, i) => (
            <span
              className="text-fg-3 flex items-start gap-1.5 text-[12px]"
              // Steps never change once a run is folded, so their order is their identity.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above.
              key={i}
            >
              <span className="mt-[2px] shrink-0">
                {EVENT_ICONS[step.icon]}
              </span>
              <span className="selectable line-clamp-2">{step.text}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
