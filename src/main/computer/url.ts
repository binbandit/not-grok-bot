const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const WEB_SCHEME = /^https?:\/\//iu;
const HOST_LIKE = /^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/\S*)?$/u;
const LOCALHOST = /^localhost(?::\d+)?(?:\/\S*)?$/u;

/** Bot screens only ever show web pages, never local files or browser internals. */
export const isWebUrl = (url: string) => WEB_SCHEME.test(url);

/** Normalizes what a person (or bot) types in an address bar into a web URL. */
export function toUrl(input: string): string {
  const trimmed = input.trim();
  if (LOCALHOST.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (HOST_LIKE.test(trimmed)) {
    return `https://${trimmed}`;
  }
  if (HAS_SCHEME.test(trimmed) && !trimmed.includes(" ")) {
    if (!isWebUrl(trimmed)) {
      throw new Error(
        "Only web pages (http or https) can be opened on a bot's screen."
      );
    }
    return trimmed;
  }
  return `https://search.brave.com/search?q=${encodeURIComponent(trimmed)}`;
}
