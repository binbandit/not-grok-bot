import type { Bot, Project } from "@/shared/types";

// `ngb ask QA …` names a bot the way the human would: by name, in any case.
// A project's name reaches its chief, since the chief owns the repo.

const WHITESPACE_RUN = /\s+/gu;
/** How many names an error lists before it stops. */
const LISTED_NAMES = 12;

const normal = (text: string) =>
  text.trim().replace(WHITESPACE_RUN, " ").toLowerCase();

const quoted = (names: string[]) => names.map((name) => `"${name}"`).join(", ");

export function matchBot(
  query: string,
  bots: readonly Bot[],
  projects: readonly Project[]
): { bot: Bot } | { error: string } {
  const wanted = normal(query);
  const byId = bots.find((bot) => bot.id === query.trim());
  if (byId) {
    return { bot: byId };
  }
  const named = bots.filter((bot) => normal(bot.name) === wanted);
  if (named.length === 1 && named[0]) {
    return { bot: named[0] };
  }
  if (named.length > 1) {
    return {
      error: `${named.length} bots are called "${named[0]?.name}". Use an id from \`ngb bots --json\` instead.`,
    };
  }
  const project = projects.find(
    (candidate) => normal(candidate.name) === wanted
  );
  const chief = project
    ? bots.find((bot) => bot.id === project.chiefBotId)
    : undefined;
  if (chief) {
    return { bot: chief };
  }

  const names = bots.map((bot) => bot.name);
  if (names.length === 0) {
    return { error: "There are no bots yet. Make one in Not Grok Bot first." };
  }
  // A name with spaces typed without quotes arrives as its first word.
  const close = names.filter((name) => {
    const candidate = normal(name);
    return candidate.includes(wanted) || wanted.includes(candidate);
  });
  if (close.length > 0) {
    return {
      error: `There's no bot called "${query.trim()}". Did you mean ${quoted(close.slice(0, 3))}? Quote names that have spaces.`,
    };
  }
  const listed = quoted(names.slice(0, LISTED_NAMES));
  const more =
    names.length > LISTED_NAMES
      ? ` and ${names.length - LISTED_NAMES} more`
      : "";
  return {
    error: `There's no bot called "${query.trim()}". Your bots: ${listed}${more}.`,
  };
}
