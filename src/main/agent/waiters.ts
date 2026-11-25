// Bots sometimes have to wait on the human: an approval, a takeover, a teammate.
// A waiter is a promise keyed by the chat item that asked, settled from the UI.

type Outcome<T> =
  | { status: "resolved"; value: T }
  | { status: "timeout" }
  | { status: "aborted" };

const waiting = new Map<string, (value: unknown) => void>();

export function waitFor<T>(
  id: string,
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<Outcome<T>> {
  return new Promise((settle) => {
    const finish = (outcome: Outcome<T>) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      waiting.delete(id);
      settle(outcome);
    };
    const onAbort = () => finish({ status: "aborted" });
    const timer = setTimeout(
      () => finish({ status: "timeout" }),
      options.timeoutMs
    );
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    waiting.set(id, (value) =>
      finish({ status: "resolved", value: value as T })
    );
  });
}

/** Returns false when nothing was waiting (e.g. it already expired). */
export function settleWaiter(id: string, value: unknown): boolean {
  const resolve = waiting.get(id);
  resolve?.(value);
  return resolve !== undefined;
}
