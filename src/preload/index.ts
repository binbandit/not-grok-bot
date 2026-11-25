import type { IpcRendererEvent } from "electron";
import { contextBridge, ipcRenderer } from "electron";

// The renderer gets exactly two capabilities: call an Api method, and listen
// for main-process events. Both are typed on the renderer side (lib/bridge.ts).

contextBridge.exposeInMainWorld("ngb", {
  invoke: (method: string, ...args: unknown[]) =>
    ipcRenderer.invoke(`api:${method}`, ...args),
  on: (event: string, listener: (payload: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: unknown) =>
      listener(payload);
    ipcRenderer.on(`ev:${event}`, wrapped);
    return () => ipcRenderer.off(`ev:${event}`, wrapped);
  },
  platform: process.platform,
});
