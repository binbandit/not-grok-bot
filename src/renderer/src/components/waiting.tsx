import {
  Hand,
  MessageCircleQuestionMark,
  ShieldQuestionMark,
} from "lucide-react";
import { cx } from "@/components/ui";
import type { Waiting } from "@/shared/types";

// What a chat waits on the human for, in its sidebar row and the switcher:
// a busy bot reads "Working…", one that's blocked on you says on what.

const ICONS = {
  approval: ShieldQuestionMark,
  question: MessageCircleQuestionMark,
  takeover: Hand,
} as const;

/** The ask in a few words, with an icon for its kind. */
export function WaitingLine({
  waiting,
  className,
}: {
  waiting: Waiting;
  className?: string;
}) {
  const Icon = ICONS[waiting.kind];
  return (
    <span
      className={cx("flex min-w-0 items-center gap-1 text-fg", className)}
      data-testid="waiting"
    >
      <Icon className="text-attention shrink-0" size={13} strokeWidth={2.2} />
      <span className="truncate">{waiting.text}</span>
    </span>
  );
}
