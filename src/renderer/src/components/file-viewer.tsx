import { FolderOpen, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Markdown } from "@/components/markdown";
import { IconButton } from "@/components/ui";
import { api } from "@/lib/bridge";
import { actions } from "@/lib/store";

const MARKDOWN_FILE = /\.(?:md|markdown)$/iu;

type Contents =
  | Awaited<ReturnType<typeof api.readFile>>
  | { kind: "error"; message: string };

/** A sheet that previews a workspace file: markdown rendered, text as-is, images inline. */
export function FileViewer({ path }: { path: string }) {
  const [contents, setContents] = useState<Contents | null>(null);
  const name = path.split("/").pop() ?? path;
  const close = () => actions.openModal(null);

  useEffect(() => {
    void api
      .readFile(path)
      .then(setContents)
      .catch((error: unknown) =>
        setContents({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        })
      );
  }, [path]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-8">
      <button
        aria-label="Close"
        className="absolute inset-0 cursor-default"
        onClick={close}
        type="button"
      />
      <div
        className="animate-rise bg-raised shadow-float ring-line relative flex h-full max-h-[860px] w-[min(820px,100%)] flex-col overflow-hidden rounded-[22px] ring-1"
        data-testid="file-viewer"
        role="dialog"
      >
        <header className="border-line flex h-14 shrink-0 items-center gap-2 border-b px-4">
          <IconButton className="bg-surface" label="Close" onClick={close}>
            <X size={16} />
          </IconButton>
          <span className="flex-1 truncate text-[14px] font-semibold">
            {name}
          </span>
          <IconButton
            label="Show in Finder"
            onClick={() => void api.revealInFinder(path)}
          >
            <FolderOpen size={17} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          {!contents && (
            <Loader2
              className="text-fg-3 mx-auto mt-10 animate-spin"
              size={20}
            />
          )}
          {contents?.kind === "text" &&
            (MARKDOWN_FILE.test(path) ? (
              <Markdown
                className="text-[14.5px] leading-relaxed"
                text={contents.text}
              />
            ) : (
              <pre className="selectable font-mono text-[12.5px] leading-relaxed break-words whitespace-pre-wrap">
                {contents.text}
              </pre>
            ))}
          {contents?.kind === "image" && (
            // biome-ignore lint/correctness/useImageSize: previews show the image at its own size.
            <img
              alt={name}
              className="mx-auto max-h-full rounded-xl"
              src={contents.dataUrl}
            />
          )}
          {contents?.kind === "binary" && (
            <p className="text-fg-2 mt-10 text-center">
              This file can't be previewed. Use Show in Finder to open it.
            </p>
          )}
          {contents?.kind === "error" && (
            <p className="text-danger mt-10 text-center">{contents.message}</p>
          )}
        </div>
      </div>
    </div>
  );
}
