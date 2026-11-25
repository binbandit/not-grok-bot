const HAS_SCHEME = /^(?:https?|file|data|about):/iu;
const HOST_LIKE = /^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/\S*)?$/u;
const LOCALHOST = /^localhost(?::\d+)?(?:\/\S*)?$/u;

/** Normalizes what a person (or bot) types in an address bar into a URL. */
export function toUrl(input: string): string {
  const trimmed = input.trim();
  if (HAS_SCHEME.test(trimmed)) {
    return trimmed;
  }
  if (LOCALHOST.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (HOST_LIKE.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://search.brave.com/search?q=${encodeURIComponent(trimmed)}`;
}
