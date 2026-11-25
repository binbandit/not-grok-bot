import type { Api, Events } from "@/shared/api";

type Bridge = {
  invoke: (method: string, ...args: unknown[]) => Promise<unknown>;
  on: (event: string, listener: (payload: unknown) => void) => () => void;
  platform: string;
};

declare global {
  // biome-ignore lint/style/useConsistentTypeDefinitions: augmenting a global needs interface merging.
  interface Window {
    ngb: Bridge;
  }
}

/** Every main-process method, typed from the shared contract. */
export const api = new Proxy({} as Api, {
  get:
    (_target, method: string) =>
    (...args: unknown[]) =>
      window.ngb.invoke(method, ...args),
});

export function on<K extends keyof Events>(
  event: K,
  listener: (payload: Events[K]) => void
): () => void {
  return window.ngb.on(event, listener as (payload: unknown) => void);
}
