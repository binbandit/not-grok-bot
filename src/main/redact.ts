import type { Item } from "@/shared/types";

// Text that leaves the moment it was written in (the log, a bot's history,
// an export, `ngb chat` and MCP) has credentials masked first. A key the app
// itself holds is masked by name where it's known (see the gateway engine);
// everything else is found by its shape or by what it sits next to.

/** Shapes of credentials that are secret wherever they turn up. */
export const TOKEN_SHAPES = [
  // OpenAI, Anthropic, and the many APIs that copied their sk- prefix. Real
  // ones mix digits and capitals, which keeps CSS names like sk-loading-spinner out.
  /\bsk-(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Z])[A-Za-z0-9_-]{20,}/gu,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/gu,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/gu,
  /\bglpat-[A-Za-z0-9_-]{20,}/gu,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/gu,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  /\bAIza[0-9A-Za-z_-]{35}/gu,
  /\blin_(?:api|oauth)_[A-Za-z0-9]{20,}/gu,
  /\bnpm_[A-Za-z0-9]{36}\b/gu,
  /\b(?:pk|sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/gu,
  /\bhf_[A-Za-z0-9]{30,}/gu,
  // JSON Web Tokens: three base64url parts, the first a JSON header.
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu,
];

export const MASK = "[redacted]";

/** Credentials known by where they sit rather than by their shape. */
const IN_CONTEXT: [RegExp, string][] = [
  // sk-…, pk-…, rk-… keys too short or plain for the shapes above.
  [/\b(?:sk|pk|rk)-[\w-]{8,}/gu, MASK],
  // A Bearer or Basic credential, with its scheme kept so the line still reads.
  // The value has to look like one (long, with a digit), so prose stays.
  [
    /\b(?<scheme>Bearer|Basic)\s+(?=[\w.~+/-]*\d)[\w.~+/-]{8,}=*/giu,
    `$<scheme> ${MASK}`,
  ],
  // The password in user:password@host.
  [
    /(?<before>\b[a-z][a-z\d+.-]*:\/\/[^\s:/@]+:)[^\s/@]+@/giu,
    `$<before>${MASK}@`,
  ],
  // key=value, "key": "value" and query parameters whose name says it's a credential.
  // An Authorization header's scheme (Bearer, Basic, token) stays readable.
  [
    /\b(?<name>[\w-]*(?:api[_-]?key|token|secret|passw(?:or)?d|signature|credential|authorization)[\w-]*)(?<sep>["']?\s*[:=]\s*["']?)(?<scheme>(?:Bearer|Basic|token)\s+)?[^\s"',;}&]+/giu,
    `$<name>$<sep>$<scheme>${MASK}`,
  ],
  // Short query parameters that sign a URL or key it (Azure's sig=, Google's key=).
  [/(?<before>[?&](?:sig|key)=)[^\s"'&]+/giu, `$<before>${MASK}`],
  // --password hunter2, --api-key abc: a flag named for a credential and its value.
  [
    /(?<flag>(?:^|\s)--?[\w-]*(?:token|secret|passw(?:or)?d|api[_-]?key)[\w-]*)\s+(?!-)[^\s"';|&]+/giu,
    `$<flag> ${MASK}`,
  ],
];

/** Masks anything that looks like a credential, by its shape or by what it sits next to. */
export function redactShapes(text: string): string {
  const shaped = TOKEN_SHAPES.reduce(
    (masked, shape) => masked.replace(shape, MASK),
    text
  );
  return IN_CONTEXT.reduce(
    (masked, [pattern, replacement]) => masked.replace(pattern, replacement),
    shaped
  );
}

/** A value known to be secret by where it came from (the human's shell exports it as GITHUB_TOKEN, say). */
export type KnownSecret = { name: string; value: string };

/** What a secret's value is shown as, the way a pack shows a connector's. */
export const placeholder = (name: string) => `{{secret:${name}}}`;

/** `text` with each secret's value swapped for its placeholder. Longer values go first, so one holding another goes whole. */
export const maskSecrets = (text: string, secrets: readonly KnownSecret[]) =>
  [...secrets]
    .sort((a, b) => b.value.length - a.value.length)
    .reduce(
      (masked, { name, value }) => masked.replaceAll(value, placeholder(name)),
      text
    );

/** The secrets in the environment commands run with, as last read (see shell-env.ts). */
let known: readonly KnownSecret[] = [];

/** Makes redact() mask these by value too, from now on. */
export function rememberSecrets(secrets: readonly KnownSecret[]) {
  known = secrets;
}

/**
 * Masks anything that looks like a credential, and the human's known secrets
 * by value. Those go last: a shape the rules mask first is gone already, and
 * the rules would read a placeholder ("secret:NAME") as a name and its value.
 */
export const redact = (text: string) => maskSecrets(redactShapes(text), known);

/** How much of the end of `text` could be the start of a secret, cut off before the rest of it came. */
function partialSecretAtEnd(text: string, secrets: readonly KnownSecret[]) {
  let held = 0;
  for (const { value } of secrets) {
    const first = value.charAt(0);
    // From the earliest start a part of this value fits in, so the first hit is the longest.
    for (
      let at = text.indexOf(first, Math.max(0, text.length - value.length + 1));
      at !== -1 && text.length - at > held;
      at = text.indexOf(first, at + 1)
    ) {
      if (value.startsWith(text.slice(at))) {
        held = text.length - at;
        break;
      }
    }
  }
  return held;
}

/**
 * Masks secrets in text that comes in pieces, like a command's output, so a
 * value split between two pieces is still masked: whatever could be the start
 * of one is held back until the next piece says whether it is.
 */
export function secretMasker(secrets: readonly KnownSecret[]) {
  let held = "";
  return {
    /** The masked text that's settled, now that `piece` came. */
    push(piece: string) {
      const masked = maskSecrets(held + piece, secrets);
      const cut = masked.length - partialSecretAtEnd(masked, secrets);
      held = masked.slice(cut);
      return masked.slice(0, cut);
    },
    /** What's held back for now: never a whole secret, so it can be shown once no more is coming. */
    held: () => held,
  };
}

/**
 * What's kept of an item. An approval shows the human exactly what would run
 * while they decide; once answered (or expired) nobody needs a credential that
 * was in it, so the kept copy has it masked. The command itself never ran from
 * this text: the tool holds its own copy.
 */
export const forKeeping = (item: Item): Item =>
  item.kind === "approval" && item.status !== "pending"
    ? { ...item, detail: redact(item.detail) }
    : item;
