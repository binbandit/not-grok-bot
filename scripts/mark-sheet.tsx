// Renders every mark shape, color and eye style (and a random sample of whole
// looks) at 100 and 24 px, in light and dark, so a new one can be judged next
// to the rest before it ships. Headless Chromium draws it; no window opens.
// Usage: just marks <out-dir>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkGlyph } from "@/components/mark";
import type { Mark, MarkColor } from "@/shared/types";
import { MARK_COLORS, MARK_EYES, MARK_SHAPES } from "@/shared/types";

const out = process.argv[2] ?? "mark-sheet";
mkdirSync(out, { recursive: true });

const COLORS = Object.keys(MARK_COLORS) as MarkColor[];
const at = <T,>(list: readonly T[], index: number) =>
  list[index % list.length] as T;

// The same sample every run, so two sheets can be compared side by side.
let seed = 7;
const random = () => {
  seed = (seed * 16_807) % 2_147_483_647;
  return seed / 2_147_483_647;
};
const any = <T,>(list: readonly T[]) =>
  at(list, Math.floor(random() * list.length));

const Section = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <section>
    <h2>{title}</h2>
    <div className="row">{children}</div>
  </section>
);

const Cell = ({
  mark,
  label,
  sizes = [100, 24, 16],
  state,
}: {
  mark: Mark;
  label?: string;
  sizes?: number[];
  state?: "glance" | "blink";
}) => (
  <figure className={state === "glance" ? "mark-host glancing" : undefined}>
    <div className="sizes">
      {sizes.map((size) => (
        <MarkGlyph
          key={size}
          mark={mark}
          react={state === "blink"}
          size={size}
        />
      ))}
    </div>
    {label ? <figcaption>{label}</figcaption> : null}
  </figure>
);

const sample = new Map<string, Mark>();
while (sample.size < 24) {
  const mark = {
    color: any(COLORS),
    shape: any(MARK_SHAPES),
    eyes: any(MARK_EYES),
  };
  sample.set(`${mark.color}-${mark.shape}-${mark.eyes}`, mark);
}

const sheet = (
  <main>
    <Section title="Shapes">
      {MARK_SHAPES.map((shape, i) => (
        <Cell
          key={shape}
          label={shape}
          mark={{ color: at(COLORS, i + 2), shape }}
        />
      ))}
    </Section>
    <Section title="Colors">
      {COLORS.map((color, i) => (
        <Cell
          key={color}
          label={color}
          mark={{ color, shape: at(["circle", "blob", "square"], i) }}
          sizes={[64, 24, 16]}
        />
      ))}
    </Section>
    <Section title="Eyes">
      {MARK_EYES.map((eyes, i) => (
        <Cell
          key={eyes}
          label={eyes}
          mark={{ color: at(COLORS, i + 4), shape: "circle", eyes }}
        />
      ))}
    </Section>
    <Section title="Eyes on every shape (48 px; glancing, then mid-blink)">
      {MARK_SHAPES.map((shape, i) => (
        <div className="grid" key={shape}>
          <span className="name">{shape}</span>
          {MARK_EYES.map((eyes) => (
            <Cell
              key={eyes}
              mark={{ color: at(COLORS, i + 2), shape, eyes }}
              sizes={[48]}
            />
          ))}
          {MARK_EYES.map((eyes) => (
            <Cell
              key={`${eyes}-glance`}
              mark={{ color: at(COLORS, i + 2), shape, eyes }}
              sizes={[48]}
              state="glance"
            />
          ))}
          {MARK_EYES.map((eyes) => (
            <Cell
              key={`${eyes}-blink`}
              mark={{ color: at(COLORS, i + 2), shape, eyes }}
              sizes={[48]}
              state="blink"
            />
          ))}
        </div>
      ))}
    </Section>
    <Section title="A random sample of looks">
      {[...sample].map(([key, mark]) => (
        <Cell key={key} mark={mark} sizes={[100, 24]} />
      ))}
    </Section>
  </main>
);

// The app's own mark rules (hop, blink, glance, the black outline), straight from styles.css.
const styles = readFileSync(
  join(import.meta.dirname, "../src/renderer/src/styles.css"),
  "utf8"
);
const markRules = styles.slice(
  styles.indexOf("/* A mark says hi"),
  styles.indexOf(".animate-rise")
);
const blackRule = styles.slice(
  styles.indexOf("/* Black marks"),
  styles.indexOf("/* Markdown inside")
);

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
:root { color-scheme: light dark; }
body { margin: 0; padding: 28px; font: 12px -apple-system, system-ui, sans-serif; background: #fff; color: #6e6e73; }
@media (prefers-color-scheme: dark) { body { background: #000; color: #98989f; } }
h2 { font-size: 13px; font-weight: 600; margin: 28px 0 12px; }
.row { display: flex; flex-wrap: wrap; gap: 18px 22px; }
figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 6px; }
.sizes { display: flex; align-items: flex-end; gap: 10px; }
.grid { display: flex; align-items: center; gap: 10px; width: 100%; }
.grid figure { gap: 0; }
.grid > figure:nth-of-type(${MARK_EYES.length + 1}), .grid > figure:nth-of-type(${MARK_EYES.length * 2 + 1}) { margin-left: 22px; }
.name { width: 64px; }
.glancing .mark-gaze { transform: translate(4px, -3.5px); transition: none; }
${markRules}
${blackRule}
</style></head><body>${renderToStaticMarkup(sheet)}</body></html>`;
writeFileSync(join(out, "marks.html"), html);

const browser = await chromium.launch();
for (const colorScheme of ["light", "dark"] as const) {
  // biome-ignore lint/performance/noAwaitInLoops: one look at a time.
  const page = await browser.newPage({
    colorScheme,
    viewport: { width: 1680, height: 900 },
    deviceScaleFactor: 2,
  });
  await page.setContent(html);
  // Freeze the reacting marks at the bottom of their blink.
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = 240;
    }
  });
  // One picture per section, small enough to look at closely.
  const sections = await page.locator("section").all();
  for (const [index, section] of sections.entries()) {
    // biome-ignore lint/performance/noAwaitInLoops: one picture at a time.
    await section.screenshot({
      path: join(out, `${index + 1}-${colorScheme}.png`),
    });
  }
  await page.close();
}
await browser.close();
console.log(`Wrote the sheet to ${out}`);
