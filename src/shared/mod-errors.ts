// How a broken mod is described in status.json and Settings: the error, and
// where in the mod's files it happened, from main.js in the main process or
// ui.js in the window alike. Pure, so it's tested without Electron.

const TRAILING_SLASH = /\/$/u;
/**
 * Where in a stack frame, after the mod folder's URL: main.js?ngb-v=3:4:7 in
 * the main process, 3/ui.js:4:7 in the window (the version leads the path).
 */
const LOCATION =
  /^(?:\d+\/)?(?<file>[^?:\s)]+)(?:\?[^:\s)]*)?:(?<line>\d+)(?::(?<column>\d+))?/u;

/**
 * A one-line reason a mod failed, with where in its files: "SyntaxError:
 * Unexpected token '}' (main.js:4)". `folderUrl` is the mod folder's URL (file: or ngb-mod:).
 */
export function describeModError(error: unknown, folderUrl: string): string {
  const message =
    error instanceof Error
      ? `${error.name === "Error" ? "" : `${error.name}: `}${error.message}`
      : String(error);
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  const prefix = `${folderUrl.replace(TRAILING_SLASH, "")}/`;
  const at = stack.indexOf(prefix);
  if (at === -1) {
    return message;
  }
  const location = LOCATION.exec(stack.slice(at + prefix.length))?.groups;
  if (!location) {
    return message;
  }
  const file = decodeURIComponent(location.file ?? "");
  return `${message} (${file}:${location.line}${location.column ? `:${location.column}` : ""})`;
}
