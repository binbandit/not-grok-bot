import { existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { asset } from "@/lib/shared";

// The app in light and dark, as e2e/screenshots.spec.ts captures it into
// .github/assets/ (scripts/copy-assets.ts brings them into public/screens/).
// The page shows the one that matches the reader's theme. They come framed as
// Mac windows, shadow and all, so they're shown as they are. A scene that
// hasn't been captured yet is left out rather than breaking the build.

const SCREENS = join(process.cwd(), "public", "screens");

const exists = (file: string) => existsSync(join(SCREENS, file));

/** A PNG's size in pixels, from its header, so the page saves the picture's room before it loads. */
function pngSize(file: string) {
  const header = Buffer.alloc(24);
  readSync(openSync(join(SCREENS, file), "r"), header, 0, 24, 0);
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

export function Screenshot({
  name,
  alt,
  caption,
}: {
  name: string;
  alt: string;
  caption?: string;
}) {
  const light = `${name}-light.png`;
  const dark = `${name}-dark.png`;
  const hasLight = exists(light);
  const hasDark = exists(dark);
  if (!(hasLight || hasDark)) {
    return null;
  }
  const image = (file: string, className: string) => {
    const { width, height } = pngSize(file);
    return (
      <img
        alt={alt}
        className={`h-auto w-full ${className}`}
        decoding="async"
        height={height}
        loading="lazy"
        src={asset(`screens/${file}`)}
        width={width}
      />
    );
  };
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
      {caption ? (
        <figcaption className="text-fd-muted-foreground mt-2 text-center text-sm">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}
