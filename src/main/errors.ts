/** Gateway errors bury the useful part; surface the provider's message when there is one. */
export function describeError(error: unknown): string {
  if (error && typeof error === "object") {
    const { responseBody, message } = error as {
      responseBody?: string;
      message?: string;
    };
    if (responseBody) {
      try {
        const parsed = JSON.parse(responseBody) as {
          error?: { message?: string } | string;
        };
        const detail =
          typeof parsed.error === "string"
            ? parsed.error
            : parsed.error?.message;
        if (detail) {
          return detail;
        }
      } catch {
        // Not JSON; fall through to the generic message.
      }
    }
    if (message) {
      return message;
    }
  }
  return String(error);
}
