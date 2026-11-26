import { FolderOpen } from "lucide-react";
import { cx } from "@/components/ui";
import { api } from "@/lib/bridge";
import type { DraftChanges } from "@/shared/types";

/** What a bot's draft of a mod (or of theme.css) would change, on the card that asks to load it. */
export function DraftChangesView({
  changes,
  pending,
}: {
  changes: DraftChanges;
  pending: boolean;
}) {
  const added = changes.files.reduce((sum, file) => sum + file.added, 0);
  const removed = changes.files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <div className="mt-2">
      <div className="text-fg-2 flex items-center gap-2 text-[12.5px]">
        <span>
          {changes.files.length} {changes.files.length === 1 ? "file" : "files"}{" "}
          · <span className="text-success">+{added}</span>{" "}
          <span className="text-danger">-{removed}</span>
        </span>
        {pending ? (
          <button
            className="text-link ml-auto inline-flex items-center gap-1 hover:underline"
            onClick={() => void api.openModDraft(changes.target)}
            type="button"
          >
            <FolderOpen size={13} />
            Show files
          </button>
        ) : null}
      </div>
      <div className="selectable bg-raised ring-line mt-2 max-h-80 overflow-y-auto rounded-xl ring-1">
        {changes.files.map((file) => (
          <section
            className="not-last:border-line not-last:border-b"
            key={file.path}
          >
            <header className="bg-surface sticky top-0 flex items-center gap-2 px-3 py-1.5 text-[12px]">
              <span className="min-w-0 flex-1 truncate font-mono">
                {file.path}
              </span>
              {file.isNew ? <span className="text-fg-3">new</span> : null}
              <span className="font-mono text-[11.5px]">
                <span className="text-success">+{file.added}</span>{" "}
                <span className="text-danger">-{file.removed}</span>
              </span>
            </header>
            <div className="overflow-x-auto">
              <pre className="w-max min-w-full py-1 font-mono text-[11.5px] leading-[1.55]">
                {file.lines.map((line, i) => (
                  <div
                    className={cx(
                      "px-3 whitespace-pre",
                      line.kind === "add" && "bg-success/12 text-success",
                      line.kind === "remove" && "bg-danger/10 text-danger",
                      line.kind === "hunk" && "text-link bg-link/5"
                    )}
                    // biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no identity besides their position.
                    key={i}
                  >
                    {line.text || " "}
                  </div>
                ))}
              </pre>
            </div>
          </section>
        ))}
      </div>
      {changes.truncated ? (
        <p className="text-fg-3 mt-1.5 text-[12px]">
          The rest didn't fit here. Show files has all of it.
        </p>
      ) : null}
    </div>
  );
}
