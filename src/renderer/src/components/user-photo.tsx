import type { DragEvent } from "react";
import { useState } from "react";
import { Button, cx, Field } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import { MAX_PHOTO_BYTES, TOO_BIG } from "@/shared/photo";

const WHITESPACE = /\s+/u;

/** Up to two letters from your name, for when there's no photo. */
const initialsOf = (name: string) =>
  name
    .trim()
    .split(WHITESPACE)
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "ME";

/** You, as the app shows you: your photo (a GIF animates), or your initials. */
export function UserPhoto({ size = 32 }: { size?: number }) {
  const photo = useStore((state) => state.photo);
  const name = useStore((state) => state.settings.userName);
  if (photo) {
    return (
      <img
        alt=""
        className="ring-line shrink-0 rounded-full object-cover ring-1"
        draggable={false}
        height={size}
        src={photo}
        style={{ width: size, height: size }}
        width={size}
      />
    );
  }
  return (
    <span
      className="bg-surface text-fg-2 ring-line inline-flex shrink-0 items-center justify-center rounded-full font-medium ring-1"
      // 11.5px at the sidebar's 32px, and in step at any size.
      style={{ width: size, height: size, fontSize: size * 0.36 }}
    >
      {initialsOf(name)}
    </span>
  );
}

type Outcome = { error: string } | null;

const draggingFiles = (event: DragEvent) =>
  event.dataTransfer.types.includes("Files");

/** Settings' photo: pick or drop a picture or GIF, go back to your GitHub photo, or use your initials. */
export function PhotoField() {
  const photo = useStore((state) => state.photo);
  const source = useStore((state) => state.settings.photo);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const run = async (action: () => Promise<Outcome>) => {
    setBusy(true);
    setProblem(null);
    const outcome = await action();
    setBusy(false);
    setProblem(outcome ? outcome.error : null);
  };

  // Handled here, so the window's own drop (bot packs) leaves it alone.
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    const [file] = event.dataTransfer.files;
    if (!file) {
      return;
    }
    void run(async () =>
      file.size > MAX_PHOTO_BYTES
        ? { error: TOO_BIG }
        : api.setPhoto(new Uint8Array(await file.arrayBuffer()))
    );
  };

  return (
    <Field
      hint={
        problem ? (
          <span className="text-danger">{problem}</span>
        ) : over ? (
          "Drop it to make it your photo."
        ) : source === "github" ? (
          "Choose or drop a picture or GIF. Until then, your GitHub photo is used."
        ) : (
          "Choose or drop a picture or GIF."
        )
      }
      label="Photo"
    >
      {(id) => (
        <div className="flex items-center gap-4 px-1">
          <button
            aria-label="Choose a photo"
            className={cx(
              "rounded-full ring-offset-2 ring-offset-bg transition hover:opacity-85 disabled:opacity-60",
              over && "ring-link ring-2"
            )}
            disabled={busy}
            id={id}
            onClick={() => void run(api.choosePhoto)}
            onDragLeave={() => setOver(false)}
            onDragOver={(event) => {
              if (draggingFiles(event)) {
                event.preventDefault();
                setOver(true);
              }
            }}
            onDrop={drop}
            type="button"
          >
            <UserPhoto size={64} />
          </button>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void run(api.choosePhoto)}>
              Choose…
            </Button>
            {/* Also there when the GitHub photo couldn't be fetched, to try again. */}
            {source !== "github" || !photo ? (
              <Button
                disabled={busy}
                onClick={() => void run(api.fetchGitHubPhoto)}
              >
                Use GitHub photo
              </Button>
            ) : null}
            {photo ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api.removePhoto();
                    return null;
                  })
                }
              >
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </Field>
  );
}
