import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { cx } from "@/components/ui";

// An alert-style confirmation, in the app's own look. Await `confirmDialog(...)`,
// or `confirmWithOption(...)` when the answer comes with a checkbox.

type Options = {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Omit the Cancel button for plain notices. */
  cancellable?: boolean;
  danger?: boolean;
};

type Request = Options & {
  /** A checkbox label; unticked to start. */
  option?: string;
  /** Null when cancelled. */
  resolve: (answer: { checked: boolean } | null) => void;
};

/** About as many characters as fit on one of two side-by-side buttons. */
const STACK_AFTER_CHARS = 16;

const useDialog = create<{ request: Request | null }>()(() => ({
  request: null,
}));

export function confirmDialog(options: Options): Promise<boolean> {
  return new Promise((resolve) =>
    useDialog.setState({
      request: {
        cancellable: true,
        ...options,
        resolve: (answer) => resolve(answer !== null),
      },
    })
  );
}

/** Resolves null when cancelled, otherwise whether the checkbox was ticked. */
export function confirmWithOption(
  options: Options & { option: string }
): Promise<{ checked: boolean } | null> {
  return new Promise((resolve) =>
    useDialog.setState({ request: { cancellable: true, ...options, resolve } })
  );
}

export function DialogHost() {
  const request = useDialog((state) => state.request);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!request) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        useDialog.setState({ request: null });
        setChecked(false);
        request.resolve(event.key === "Enter" ? { checked } : null);
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [request, checked]);

  if (!request) {
    return null;
  }
  const answer = (confirmed: boolean) => {
    useDialog.setState({ request: null });
    setChecked(false);
    request.resolve(confirmed ? { checked } : null);
  };
  const confirmLabel = request.confirmLabel ?? "OK";
  // Like an iOS alert, buttons whose labels won't fit side by side stack, the action on top.
  const stacked = confirmLabel.length > STACK_AFTER_CHARS;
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
        {request.option ? (
          <label className="bg-surface hover:bg-surface-strong mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] leading-snug transition">
            <input
              checked={checked}
              className="peer sr-only"
              onChange={(event) => setChecked(event.target.checked)}
              type="checkbox"
            />
            <span
              className={cx(
                "flex size-[18px] shrink-0 items-center justify-center rounded-md transition peer-focus-visible:ring-2 peer-focus-visible:ring-link/60",
                checked
                  ? "bg-accent text-accent-fg"
                  : "bg-raised ring-1 ring-line"
              )}
            >
              {checked ? <Check size={12} strokeWidth={3} /> : null}
            </span>
            {request.option}
          </label>
        ) : null}
        <div className={cx("mt-4 flex gap-2", stacked && "flex-col-reverse")}>
          {request.cancellable ? (
            <button
              className={cx(
                "bg-surface hover:bg-surface-strong h-9 rounded-full text-[13.5px] font-medium",
                stacked ? "w-full" : "flex-1"
              )}
              onClick={() => answer(false)}
              type="button"
            >
              {request.cancelLabel ?? "Cancel"}
            </button>
          ) : null}
          <button
            className={cx(
              "h-9 rounded-full px-3 font-medium text-[13.5px]",
              stacked ? "w-full" : "flex-1",
              request.danger
                ? "bg-surface text-danger hover:bg-surface-strong"
                : "bg-accent text-accent-fg hover:opacity-90"
            )}
            onClick={() => answer(true)}
            type="button"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
