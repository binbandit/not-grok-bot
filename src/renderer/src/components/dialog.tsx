import { useEffect } from "react";
import { create } from "zustand";
import { cx } from "@/components/ui";

// An alert-style confirmation, in the app's own look. Await `confirmDialog(...)`.

type Request = {
  title: string;
  message?: string;
  confirmLabel?: string;
  /** Omit the Cancel button for plain notices. */
  cancellable?: boolean;
  danger?: boolean;
  resolve: (confirmed: boolean) => void;
};

const useDialog = create<{ request: Request | null }>()(() => ({
  request: null,
}));

export function confirmDialog(
  options: Omit<Request, "resolve">
): Promise<boolean> {
  return new Promise((resolve) =>
    useDialog.setState({ request: { cancellable: true, ...options, resolve } })
  );
}

export function DialogHost() {
  const request = useDialog((state) => state.request);

  useEffect(() => {
    if (!request) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        useDialog.setState({ request: null });
        request.resolve(event.key === "Enter");
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [request]);

  if (!request) {
    return null;
  }
  const answer = (confirmed: boolean) => {
    useDialog.setState({ request: null });
    request.resolve(confirmed);
  };
  return (
    <div className="animate-fade fixed inset-0 z-[70] flex items-center justify-center bg-[var(--overlay)]">
      <div
        aria-labelledby="dialog-title"
        aria-modal
        className="animate-rise bg-raised shadow-float ring-line w-[300px] rounded-[22px] p-5 text-center ring-1"
        role="alertdialog"
      >
        <h2 className="text-[15px] font-semibold" id="dialog-title">
          {request.title}
        </h2>
        {request.message ? (
          <p className="text-fg-2 mt-1.5 text-[13px] leading-snug">
            {request.message}
          </p>
        ) : null}
        <div className="mt-4 flex gap-2">
          {request.cancellable ? (
            <button
              className="bg-surface hover:bg-surface-strong h-9 flex-1 rounded-full text-[13.5px] font-medium"
              onClick={() => answer(false)}
              type="button"
            >
              Cancel
            </button>
          ) : null}
          <button
            className={cx(
              "h-9 flex-1 rounded-full font-medium text-[13.5px]",
              request.danger
                ? "bg-surface text-danger hover:bg-surface-strong"
                : "bg-accent text-accent-fg hover:opacity-90"
            )}
            onClick={() => answer(true)}
            type="button"
          >
            {request.confirmLabel ?? "OK"}
          </button>
        </div>
      </div>
    </div>
  );
}
