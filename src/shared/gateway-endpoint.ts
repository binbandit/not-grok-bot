const TRAILING_SLASHES = /\/+$/u;

/**
 * One spelling per gateway endpoint (any case in the host, a trailing slash, a
 * default port), so the saved key's binding to its gateway survives cosmetic edits.
 */
export function gatewayEndpoint(baseURL: string): string {
  const trimmed = baseURL.trim();
  try {
    return new URL(trimmed).href.replace(TRAILING_SLASHES, "");
  } catch {
    return trimmed.replace(TRAILING_SLASHES, "");
  }
}

/** Whether two base URLs name the same gateway, the only one a saved key goes to. */
export const sameGateway = (a: string, b: string) =>
  gatewayEndpoint(a) === gatewayEndpoint(b);
