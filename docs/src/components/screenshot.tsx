import { existsSync } from "node:fs";
import { join } from "node:path";
import { asset } from "@/lib/shared";

// The app in light and dark, as e2e/screenshots.spec.ts captures it into
// .github/assets/ (scripts/copy-assets.ts brings them into public/screens/).
// The page shows the one that matches the reader's theme. They come framed as
// Mac windows, shadow and all, so they're shown as they are. A scene that
// hasn't been captured yet is left out rather than breaking the build.

const SCREENS = join(process.cwd(), "public", "screens");

const exists = (file: string) => existsSync(join(SCREENS, file));

export function Screenshot({ name, alt, caption }: { name: string; alt: string; caption?: string }) {
  const light = `${name}-light.png`;
  const dark = `${name}-dark.png`;
  const hasLight = exists(light);
  const hasDark = exists(dark);
  if (!(hasLight || hasDark)) {
    return null;
  }
  const image = (file: string, className: string) => (
    // biome-ignore lint/performance/noImgElement: a static export has no image optimizer.
    <img
      alt={alt}
      className={`w-full ${className}`}
      decoding="async"
      loading="lazy"
      src={asset(`screens/${file}`)}
    />
  );
  return (
    <figure className="not-prose my-6">
      {hasLight && hasDark ? (
        <>
          {image(light, "dark:hidden")}
          {image(dark, "hidden dark:block")}
        </>
      ) : (
        image(hasLight ? light : dark, "")
      )}
      {caption ? <figcaption className="text-fd-muted-foreground mt-2 text-center text-sm">{caption}</figcaption> : null}
    </figure>
  );
}
