import { existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { serve, file as served } from "bun";

// Serves the built site (out/) the way GitHub Pages will: under /not-grok-bot,
// with /docs/bots answered by docs/bots.html. `bun run preview`, after a build.

const BASE = "/not-grok-bot";
const out = join(import.meta.dirname, "..", "out");
const port = Number(process.env.PORT ?? 4321);
const LEADING_SLASHES = /^\/+/u;

/** The file a path is served from, the way Pages resolves it, or null for a 404. */
function fileFor(path: string): string | null {
  const inside = normalize(decodeURIComponent(path)).replace(
    LEADING_SLASHES,
    ""
  );
  const candidates = [inside, `${inside}.html`, join(inside, "index.html")];
  for (const candidate of candidates) {
    const file = join(out, candidate);
    if (file.startsWith(out) && existsSync(file) && statSync(file).isFile()) {
      return file;
    }
  }
  return null;
}

const server = serve({
  port,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/") {
      return Response.redirect(`${BASE}/`, 302);
    }
    if (!pathname.startsWith(BASE)) {
      return new Response("Not found", { status: 404 });
    }
    const file = fileFor(pathname.slice(BASE.length) || "/");
    return file
      ? new Response(served(file))
      : new Response(served(join(out, "404.html")), {
          status: 404,
          headers: { "content-type": "text/html" },
        });
  },
});

console.log(`The docs are at http://localhost:${server.port}${BASE}/`);
