import { actions, useStore } from "@/lib/store";
import { startersFor } from "@/shared/starters";
import type { Bot, Conversation, Item } from "@/shared/types";

// First things to say to a new bot, under its hello, until you've said
// anything yourself. A pick fills the composer; nothing is sent for you.

export function Starters({
  conversation,
  bot,
  items,
}: {
  conversation: Conversation;
  bot: Bot | undefined;
  items: Item[] | undefined;
}) {
  const project = useStore((state) =>
    state.projects.find(({ id }) => id === bot?.projectId)
  );
  if (
    !(bot && items) ||
    conversation.kind !== "direct" ||
    items.some(({ kind }) => kind === "user")
  ) {
    return null;
  }
  const starters = startersFor(bot, project);
  if (starters.length === 0) {
    return null;
  }
  return (
    <div className="shrink-0 px-6 pb-2">
      <div
        className="mx-auto flex max-w-[860px] flex-wrap justify-end gap-2"
        data-testid="starters"
      >
        {starters.map((starter) => (
          <button
            className="text-link ring-link/35 hover:bg-link/10 h-8 rounded-full px-3.5 text-[13px] ring-1 transition ring-inset"
            key={starter}
            onClick={() => actions.prefill(conversation.id, starter)}
            type="button"
          >
            {starter}
          </button>
        ))}
      </div>
    </div>
  );
}
