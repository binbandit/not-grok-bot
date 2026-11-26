import { useEffect } from "react";
import {
  ImportSheet,
  ModReviewSheet,
  previewPack,
} from "@/components/import-bot";
import { ShareSheet } from "@/components/share-bot";
import { api } from "@/lib/bridge";
import { usePackSheet } from "@/lib/packs";
import { MAX_PACK_BYTES, PACK_EXTENSION } from "@/shared/packs";

const hasFiles = (event: DragEvent) =>
  event.dataTransfer?.types.includes("Files") ?? false;

/**
 * Dropping a .ngbbot file anywhere on the window previews it. Other files
 * dropped outside a target that takes them do nothing, instead of the window
 * navigating to them.
 */
function usePackDrop() {
  useEffect(() => {
    const over = (event: DragEvent) => {
      if (hasFiles(event)) {
        event.preventDefault();
      }
    };
    const drop = (event: DragEvent) => {
      if (event.defaultPrevented || !hasFiles(event)) {
        return;
      }
      event.preventDefault();
      const file = [...(event.dataTransfer?.files ?? [])].find((candidate) =>
        candidate.name.toLowerCase().endsWith(`.${PACK_EXTENSION}`)
      );
      if (!file) {
        return;
      }
      // Main says no to anything this big too, but there's no point reading it in.
      void (
        file.size > MAX_PACK_BYTES
          ? Promise.resolve({ error: "This file is too big to be a bot pack." })
          : file.text().then((text) => api.readPack(text, file.name))
      ).then(previewPack);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
}

/** Where the pack sheets show, and what takes a dropped pack. Mount once. */
export function PackHost() {
  const sheet = usePackSheet((state) => state.sheet);
  usePackDrop();
  switch (sheet?.kind) {
    case "share":
      return <ShareSheet botIds={sheet.botIds} />;
    case "import":
      return (
        <ImportSheet
          // A second pack dropped over the first starts from a clean sheet.
          key={`${sheet.opened.fileName}@${sheet.opened.preview.exportedAt}`}
          opened={sheet.opened}
        />
      );
    case "review":
      return (
        <ModReviewSheet botName={sheet.botName} imported={sheet.imported} />
      );
    default:
      return null;
  }
}
