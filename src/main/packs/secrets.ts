import type { Connector } from "@/shared/types";

// A pack leaves this Mac, so nothing secret may ride along. Connector fields
// that hold a secret (an API key header, a token in the environment, a
// password in a URL) become placeholders like {{secret:GITHUB_TOKEN}} that the
// importer fills in with their own. Free text (instructions, skills, mod code)
// has well-known token shapes cut out of it instead.

/** What a placeholder's id may hold, so it reads as one word in a value. */
export const SECRET_ID = /^[A-Za-z0-9_.-]{1,64}$/u;
const PLACEHOLDERS = /\{\{secret:(?<id>[A-Za-z0-9_.-]{1,64})\}\}/gu;
const NOT_ID = /[^A-Za-z0-9_.-]+/gu;

export const placeholder = (id: string) => `{{secret:${id}}}`;

/** The ids of the placeholders in a value, in order. */
export const placeholdersIn = (value: string) =>
  Array.from(value.matchAll(PLACEHOLDERS), (match) => match.groups?.id ?? "");

/** Puts filled-in secrets in place of their placeholders. Ones left blank stay, so it's clear what's missing. */
export const fillPlaceholders = (
  value: string,
  secrets: Readonly<Record<string, string>>
) =>
  value.replace(PLACEHOLDERS, (whole, id: string) => {
    const filled = secrets[id]?.trim();
    return filled ? filled : whole;
  });

/** What free text has in place of a token it held. */
export const REMOVED = "[secret removed]";

/** Shapes of credentials that are secret wherever they turn up. */
const TOKEN_SHAPES = [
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

/** Cuts well-known token shapes out of free text. `count` says how many went. */
export function scrubText(text: string): { text: string; count: number } {
  return TOKEN_SHAPES.reduce(
    (scrubbed, shape) => {
      const found = scrubbed.text.match(shape)?.length ?? 0;
      return found === 0
        ? scrubbed
        : {
            text: scrubbed.text.replace(shape, REMOVED),
            count: scrubbed.count + found,
          };
    },
    { text, count: 0 }
  );
}

/** Words that make a name (an env variable, a header, a flag) one that holds a secret. */
const SECRET_WORDS = new Set([
  "key",
  "apikey",
  "token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "pass",
  "auth",
  "authorization",
  "credential",
  "credentials",
  "cookie",
  "session",
  "bearer",
  "jwt",
  "pat",
  "private",
  "signature",
  "dsn",
]);
const CAMEL_HUMP = /(?<before>[a-z0-9])(?<after>[A-Z])/gu;
const NOT_WORD = /[^A-Za-z0-9]+/u;

/** OPENAI_API_KEY, X-Auth-Token, apiKey, --token: yes. KEYBOARD, LOG_LEVEL: no. */
export const nameLooksSecret = (name: string) =>
  name
    .replace(CAMEL_HUMP, "$<before> $<after>")
    .split(NOT_WORD)
    .some((word) => SECRET_WORDS.has(word.toLowerCase()));

const OPAQUE = /^[A-Za-z0-9+/=_.:-]{24,}$/u;
const HAS_DIGIT = /\d/u;
const HAS_LETTER = /[A-Za-z]/u;
const LOOKS_LIKE_PATH = /^[/~.]/u;
const LOOKS_LIKE_VERSION = /^[\d.]+$/u;

/** A value with a token's shape: a known kind, or a long opaque run of letters and digits. */
export function valueLooksSecret(value: string) {
  if (scrubText(value).count > 0) {
    return true;
  }
  return (
    OPAQUE.test(value) &&
    HAS_DIGIT.test(value) &&
    HAS_LETTER.test(value) &&
    !LOOKS_LIKE_PATH.test(value) &&
    !LOOKS_LIKE_VERSION.test(value) &&
    !value.includes("://")
  );
}

export type PackSecret = { id: string; label: string };

/** Hands out placeholder ids within one connector, so two fields never share one. */
function secretList() {
  const secrets: PackSecret[] = [];
  const taken = (id: string) => secrets.some((secret) => secret.id === id);
  const declare = (wanted: string, label: string) => {
    const base = wanted.replace(NOT_ID, "_").slice(0, 60) || "secret";
    let id = base;
    for (let n = 2; taken(id); n++) {
      id = `${base}_${n}`;
    }
    secrets.push({ id, label });
    return placeholder(id);
  };
  /** A placeholder already in a value (a pack imported without filling it in) stays one. */
  const keep = (value: string, label: string) => {
    for (const id of placeholdersIn(value)) {
      if (!taken(id)) {
        secrets.push({ id, label });
      }
    }
  };
  return { secrets, declare, keep };
}

type Secrets = ReturnType<typeof secretList>;

const AUTH_SCHEME = /^(?<scheme>Bearer|Basic|Token|Bot)\s+\S/iu;
const USERINFO =
  /^(?<start>[a-z][a-z0-9+.-]*:\/\/[^/?#@:]*):(?<password>[^/?#@]+)@/iu;
const QUERY_PARAM = /(?<separator>[?&])(?<name>[^=&#]+)=(?<value>[^&#]*)/gu;

/** A URL with its password and secret-looking query values swapped for placeholders. */
function scrubUrl(url: string, list: Secrets, where: string) {
  list.keep(url, `A secret in ${where}`);
  return url
    .replace(
      USERINFO,
      (_whole, start: string, password: string) =>
        `${start}:${placeholdersIn(password).length > 0 ? password : list.declare("password", `The password in ${where}`)}@`
    )
    .replace(
      QUERY_PARAM,
      (whole, separator: string, name: string, value: string) =>
        placeholdersIn(value).length === 0 &&
        value &&
        (nameLooksSecret(name) ||
          valueLooksSecret(decodeURIComponentSafe(value)))
          ? `${separator}${name}=${list.declare(name, `${name} in ${where}`)}`
          : whole
    );
}

function decodeURIComponentSafe(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** One named value (an env variable or a header), kept or replaced. */
function scrubValue(
  name: string,
  value: string,
  list: Secrets,
  label: string
): string {
  if (placeholdersIn(value).length > 0) {
    list.keep(value, label);
    return value;
  }
  if (value.includes("://")) {
    const url = scrubUrl(value, list, label);
    if (url !== value || !nameLooksSecret(name)) {
      return url;
    }
  }
  if (!(nameLooksSecret(name) || valueLooksSecret(value))) {
    return value;
  }
  // "Bearer <token>" keeps its scheme, so the importer pastes only the token.
  const scheme = AUTH_SCHEME.exec(value)?.groups?.scheme;
  return scheme
    ? `${scheme} ${list.declare(name, `${label} (the token after ${scheme})`)}`
    : list.declare(name, label);
}

const FLAG_WITH_VALUE = /^(?<flag>--?[A-Za-z][A-Za-z0-9_-]*)=(?<value>.*)$/su;
const FLAG = /^--?[A-Za-z][A-Za-z0-9_-]*$/u;
const DASHES = /^-+/u;

function scrubArgs(args: string[], list: Secrets): string[] {
  return args.map((arg, index) => {
    const flag = FLAG_WITH_VALUE.exec(arg)?.groups;
    if (flag) {
      const { flag: name = "", value = "" } = flag;
      return `${name}=${scrubValue(name.replace(DASHES, ""), value, list, `The ${name} argument`)}`;
    }
    const previous = args[index - 1] ?? "";
    // `--token abc`: the value after a secret-sounding flag.
    if (FLAG.test(previous) && nameLooksSecret(previous) && !FLAG.test(arg)) {
      return scrubValue(
        previous.replace(DASHES, ""),
        arg,
        list,
        `The ${previous} argument`
      );
    }
    if (arg.includes("://")) {
      return scrubUrl(arg, list, `argument ${index + 1}`);
    }
    if (placeholdersIn(arg).length > 0) {
      list.keep(arg, `Argument ${index + 1}`);
      return arg;
    }
    return valueLooksSecret(arg)
      ? list.declare(`arg${index + 1}`, `Argument ${index + 1}`)
      : arg;
  });
}

const scrubRecord = (
  record: Record<string, string>,
  list: Secrets,
  label: (name: string) => string
) =>
  Object.fromEntries(
    Object.entries(record).map(([name, value]) => [
      name,
      scrubValue(name, value, list, label(name)),
    ])
  );

/** A connector without its secrets, and the placeholders the importer fills in. */
export function scrubConnector(connector: Connector) {
  const list = secretList();
  const description = scrubText(connector.description).text;
  if (connector.kind === "http") {
    return {
      connector: {
        name: connector.name,
        description,
        kind: connector.kind,
        url: scrubUrl(connector.url, list, "the URL"),
        headers: scrubRecord(
          connector.headers,
          list,
          (name) => `The ${name} header`
        ),
      },
      secrets: list.secrets,
    };
  }
  return {
    connector: {
      name: connector.name,
      description,
      kind: connector.kind,
      command: scrubText(connector.command).text,
      args: scrubArgs(connector.args, list),
      env: scrubRecord(connector.env, list, (name) => name),
    },
    secrets: list.secrets,
  };
}
