import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// The site shows the repo's own files rather than copies kept in docs/: the
// app icon, the light and dark screenshots e2e/screenshots.spec.ts writes to
// .github/assets/, and the mod API's types. They're copied in (into public/
// and generated/, both ignored by git) before every dev server and build, so
// the site always matches the repo. The build can't reach outside docs/ itself.

const docs = join(import.meta.dirname, "..");
const repo = join(docs, "..");
const publicDir = join(docs, "public");
const screens = join(publicDir, "screens");
const assets = join(repo, ".github", "assets");
const generated = join(docs, "generated");

for (const dir of [publicDir, generated]) {
  rmSync(dir, { recursive: true, force: true });
}
mkdirSync(screens, { recursive: true });
mkdirSync(generated, { recursive: true });

// The mods API reference page includes it whole (content/docs/mods/reference.mdx).
copyFileSync(
  join(repo, "src", "shared", "ngb.d.ts"),
  join(generated, "ngb.d.ts")
);

copyFileSync(join(repo, "resources", "icon.png"), join(publicDir, "icon.png"));

// The icon's artwork sits inside a 1024 canvas with room for its shadow.
// Cropped to the rounded square, it reads at logo size next to the site name.
const icon = readFileSync(join(repo, "resources", "icon.svg"), "utf8");
writeFileSync(
  join(publicDir, "logo.svg"),
  icon.replace(/viewBox="[^"]*"/u, 'viewBox="88 88 848 860"')
);

const shots = existsSync(assets)
  ? readdirSync(assets).filter((name) => name.endsWith(".png"))
  : [];
for (const name of shots) {
  copyFileSync(join(assets, name), join(screens, name));
}
console.log(`Copied the icon, ngb.d.ts and ${shots.length} screenshots.`);
