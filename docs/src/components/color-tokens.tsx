import { readFileSync } from "node:fs";
import { join } from "node:path";

// The app's color tokens for theme.css, read from the app's own files at build
// time so this table can't drift: the values from its stylesheet, and what each
// paints from the guide the app writes to its home folder (src/main/mods/guide.ts).

const repo = join(process.cwd(), "..");
const read = (path: string) => readFileSync(join(repo, path), "utf8");

const ROOT_BLOCK = /:root\s*\{(?<body>[^}]*)\}/u;
const DARK_ROOT_BLOCK =
  /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{(?<body>[^}]*)\}/u;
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
    [...(ROLES_BLOCK.exec(guide)?.groups?.body ?? "").matchAll(ROLE)].map(
      (match) => [match.groups?.name ?? "", match.groups?.role ?? ""]
    )
  );
  if (light.size === 0 || roles.size === 0) {
    throw new Error(
      "Couldn't read the app's color tokens from styles.css and guide.ts. Did their shape change?"
    );
  }
  return [...light].map(([name, value]) => ({
    name,
    light: value,
    dark: dark.get(name),
    role: roles.get(name),
  }));
}

/** A color value with a small square of it; anything else (a shadow, a number) as plain code. */
function Value({ value }: { value: string }) {
  const color = value.startsWith("#") || value.startsWith("rgb");
  return (
    <code className={color ? "whitespace-nowrap" : "text-xs"}>
      {color ? (
        <span
          aria-hidden
          className="border-fd-border mr-1.5 inline-block size-2.5 rounded-sm border align-[-1px]"
          style={{ background: value }}
        />
      ) : null}
      {value}
    </code>
  );
}

export function ColorTokens() {
  return (
    <table>
      <thead>
        <tr>
          <th>Token</th>
          {/* As narrow as their values, so what each token paints gets the room. */}
          <th className="w-0">Light</th>
          <th className="w-0">Dark</th>
          <th className="min-w-36">Paints</th>
        </tr>
      </thead>
      <tbody>
        {tokens().map((token) => (
          <tr key={token.name}>
            <td>
              <code className="whitespace-nowrap">{token.name}</code>
            </td>
            <td>
              <Value value={token.light} />
            </td>
            <td>{token.dark ? <Value value={token.dark} /> : "same"}</td>
            <td>{token.role}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
