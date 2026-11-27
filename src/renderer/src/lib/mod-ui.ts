import type { ComponentType, ReactNode } from "react";
import { useMemo } from "react";
import { create } from "zustand";
import type { UiReplaceable, UiSlots } from "@/shared/ngb";

// The window's named places (slots) and swappable pieces (replacements).
// Mods' ui.js add to them; so does the app itself where it's cheap (the
// Settings tabs), so the built-in UI is made of the same parts.

export type SlotName = keyof UiSlots;
export type ReplaceableName = keyof UiReplaceable;
export type SlotProps<N extends SlotName> = Parameters<UiSlots[N]>[0];

/** Every slot, so ngb.slot can say which exist. The Record keeps it complete. */
const SLOTS: Record<SlotName, true> = {
  "sidebar.top": true,
  "sidebar.bottom": true,
  "chat.header": true,
  "chat.empty": true,
  "composer.actions": true,
  "message.footer": true,
  "message.menu": true,
  "details.sections": true,
  "inspector.tabs": true,
  "settings.tabs": true,
  "app.overlay": true,
};
export const SLOT_NAMES = Object.keys(SLOTS) as SlotName[];
export const TAB_SLOTS: readonly SlotName[] = [
  "inspector.tabs",
  "settings.tabs",
];

const REPLACEABLE: Record<ReplaceableName, true> = {
  "sidebar.row": true,
  "sidebar.pin": true,
  "chat.header": true,
  "chat.empty": true,
  "message.bot": true,
  composer: true,
};
export const REPLACEABLE_NAMES = Object.keys(REPLACEABLE) as ReplaceableName[];

/** What a slot holds: a component, or for message.menu a function that returns menu items. */
export type SlotValue<N extends SlotName> = N extends "message.menu"
  ? UiSlots["message.menu"]
  : ComponentType<SlotProps<N>>;

export type SlotEntry<N extends SlotName> = {
  key: string;
  /** The mod's folder; null for the app's own. */
  mod: string | null;
  order: number;
  /** Tabs' label. */
  title?: string;
  icon?: ReactNode;
  value: SlotValue<N>;
};

/**
 * A mod's component in place of a built-in piece. It's handed UiReplaceable[N]
 * plus Original; `replaceable` checks that side, since the mod is plain JS.
 */
export type Replacement<_N extends ReplaceableName> = {
  key: string;
  mod: string;
  value: ComponentType<Record<string, unknown>>;
};

// Kept side by side whatever their slot. Each slot (and piece) only ever holds
// values of its own kind, which is what lets useSlot read them back as such.
type Stored = Omit<SlotEntry<SlotName>, "value"> & {
  seq: number;
  slot: SlotName;
  value: unknown;
};
type StoredReplacement = Omit<Replacement<ReplaceableName>, "value"> & {
  name: ReplaceableName;
  value: unknown;
};

const useRegistry = create<{
  entries: Stored[];
  replacements: StoredReplacement[];
}>()(() => ({ entries: [], replacements: [] }));

let seq = 0;

/** Puts an entry in a slot; returns how to take it out. */
export function addToSlot<N extends SlotName>(
  slot: N,
  entry: SlotEntry<N>
): () => void {
  seq += 1;
  const stored: Stored = { ...entry, slot, seq };
  useRegistry.setState((state) => ({ entries: [...state.entries, stored] }));
  return () =>
    useRegistry.setState((state) => ({
      entries: state.entries.filter((other) => other !== stored),
    }));
}

/** Swaps a built-in piece for a mod's; the latest one wins. Returns undo. */
export function addReplacement<N extends ReplaceableName>(
  name: N,
  replacement: Replacement<N>
): () => void {
  const stored: StoredReplacement = { ...replacement, name };
  useRegistry.setState((state) => ({
    replacements: [...state.replacements, stored],
  }));
  return () =>
    useRegistry.setState((state) => ({
      replacements: state.replacements.filter((other) => other !== stored),
    }));
}

const byOrder = (a: Stored, b: Stored) => a.order - b.order || a.seq - b.seq;

/** A slot's entries in order (by `order`, then as they were added). */
export function useSlot<N extends SlotName>(slot: N): SlotEntry<N>[] {
  const entries = useRegistry((state) => state.entries);
  return useMemo(
    () =>
      entries
        .filter((entry) => entry.slot === slot)
        .sort(byOrder) as SlotEntry<N>[],
    [entries, slot]
  );
}

/** For code that runs outside React, like building a context menu. */
export const slotEntries = <N extends SlotName>(slot: N) =>
  useRegistry
    .getState()
    .entries.filter((entry) => entry.slot === slot)
    .sort(byOrder) as SlotEntry<N>[];

export function useReplacement<N extends ReplaceableName>(
  name: N
): Replacement<N> | undefined {
  return useRegistry(
    (state) =>
      state.replacements.findLast((replacement) => replacement.name === name) as
        | Replacement<N>
        | undefined
  );
}
