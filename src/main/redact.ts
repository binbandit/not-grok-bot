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

/** Masks anything that looks like a credential. */
export function redact(text: string): string {
  const shaped = TOKEN_SHAPES.reduce(
    (masked, shape) => masked.replace(shape, MASK),
    text
  );
  return IN_CONTEXT.reduce(
    (masked, [pattern, replacement]) => masked.replace(pattern, replacement),
    shaped
  );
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
