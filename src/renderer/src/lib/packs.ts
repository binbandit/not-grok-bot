import { create } from "zustand";
import type { ImportedPack, OpenedPack } from "@/shared/packs";

// The bot pack sheets (share, import preview, mod review) keep their own
// state, so they open from anywhere: a bot's details, New chat, or a file
// dropped on the window.

type Sheet =
  | { kind: "share"; botIds: string[] }
  | { kind: "import"; opened: OpenedPack }
  | { kind: "review"; imported: ImportedPack; botName: string };

export const usePackSheet = create<{ sheet: Sheet | null }>()(() => ({
  sheet: null,
}));

export const openPackSheet = (sheet: Sheet | null) =>
  usePackSheet.setState({ sheet });
