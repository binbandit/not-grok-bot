import { readFileSync } from "node:fs";
import { join } from "node:path";

// The app's color tokens for theme.css, read from the app's own files at build
// time so this table can't drift: the values from its stylesheet, and what each
// paints from the guide the app writes to its home folder (src/main/mods/guide.ts).

const repo = join(process.cwd(), "..");
const read = (path: string) => readFileSync(join(repo, path), "utf8");

const ROOT_BLOCK = /:root\s*\{(?<body>[^}]*)\}/u;
const DARK_ROOT_BLOCK = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{(?<body>[^}]*)\}/u;
const DECLARATION = /(?<name>--[\w-]+)\s*:\s*(?<value>[^;]+);/gu;
const ROLES_BLOCK = /CSS_VARIABLE_ROLES[^{]*\{(?<body>[\s\S]*?)\n\};/u;
const ROLE = /"(?<name>--[\w-]+)":\s*"(?<role>[^"]*)"/gu;

const declarations = (body: string | undefined) =>
  new Map(
    [...(body ?? "").matchAll(DECLARATION)].map((match) => [
      match.groups?.name ?? "",
      (match.groups?.value ?? "").replace(/\s+/gu, " ").trim(),
    ])
  );

function tokens() {
  const css = read("src/renderer/src/styles.css");
  const guide = read("src/main/mods/guide.ts");
  const light = declarations(ROOT_BLOCK.exec(css)?.groups?.body);
  const dark = declarations(DARK_ROOT_BLOCK.exec(css)?.groups?.body);
  const roles = new Map(
    [...(ROLES_BLOCK.exec(guide)?.groups?.body ?? "").matchAll(ROLE)].map((match) => [
      match.groups?.name ?? "",
      match.groups?.role ?? "",
    ])
  );
  if (light.size === 0 || roles.size === 0) {
    throw new Error("Couldn't read the app's color tokens from styles.css and guide.ts. Did their shape change?");
  }
  return [...light].map(([name, value]) => ({ name, light: value, dark: dark.get(name), role: roles.get(name) }));
}

/** A small square of the color, when the value is one (not a shadow or a number). */
function Swatch({ value }: { value: string }) {
  if (!(value.startsWith("#") || value.startsWith("rgb"))) {
    return null;
  }
  return (
    <span
      aria-hidden
      className="border-fd-border mr-1.5 inline-block size-3 rounded-sm border align-[-1px]"
      style={{ background: value }}
    />
  );
}

export function ColorTokens() {
  return (
    <table>
      <thead>
        <tr>
          <th>Token</th>
          <th>Paints</th>
          <th>Light</th>
          <th>Dark</th>
        </tr>
      </thead>
      <tbody>
        {tokens().map((token) => (
          <tr key={token.name}>
            <td>
              <code>{token.name}</code>
            </td>
            <td>{token.role}</td>
            <td className="whitespace-nowrap">
              <Swatch value={token.light} />
              <code>{token.light}</code>
            </td>
            <td className="whitespace-nowrap">
              {token.dark ? (
                <>
                  <Swatch value={token.dark} />
                  <code>{token.dark}</code>
                </>
              ) : (
                "same"
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
