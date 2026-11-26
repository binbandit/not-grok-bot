import { readFile, realpath } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { protocol } from "electron";
import { MOD_SCHEME, modFileOf } from "@/mods/definitions";

// ui.js runs in the window, so the window needs to import it and the files
// next to it. They're served from the mods folder only, on the app window's
// own session (bots' browser screens have their own and can't reach them).

const TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** Must run before the app is ready: a standard, secure scheme can serve ES modules. */
export function registerModScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MOD_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

const notFound = () => new Response("Not found", { status: 404 });

/** Serves mods/<folder>/… for the mods `serves` allows (loaded, on, and not in safe mode). */
export function serveModFiles(
  modsDir: string,
  serves: (folder: string) => boolean
) {
  protocol.handle(MOD_SCHEME, async (request) => {
    const file = modFileOf(request.url);
    if (!(file && serves(file.folder))) {
      return notFound();
    }
    try {
      // Symlinks must still lead somewhere inside the mod's folder.
      const folder = await realpath(join(modsDir, file.folder));
      const path = await realpath(join(folder, ...file.path));
      if (!path.startsWith(folder + sep)) {
        return notFound();
      }
      return new Response(await readFile(path), {
        headers: {
          "content-type":
            TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
          // The window's own origin is file:// (or the dev server), so modules need CORS.
          "access-control-allow-origin": "*",
          "cache-control": "no-store",
        },
      });
    } catch {
      return notFound();
    }
  });
}
