import { X } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useEffect, useId } from "react";

/** Calls `onEscape` when Escape is pressed anywhere, for sheets and dialogs. */
export function useEscape(onEscape: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onEscape();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEscape]);
}

export const cx = (...classes: (string | false | null | undefined)[]) =>
  classes.filter(Boolean).join(" ");

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
};

export function Button({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40",
        size === "sm" && "h-7 px-3 text-[12.5px]",
        size === "md" && "h-9 px-4 text-[13.5px]",
        size === "lg" && "h-11 px-6 text-[15px]",
        variant === "primary" && "bg-accent text-accent-fg hover:opacity-90",
        variant === "secondary" && "bg-surface text-fg hover:bg-surface-strong",
        variant === "ghost" && "text-fg-2 hover:bg-surface hover:text-fg",
        variant === "danger" &&
          "bg-surface text-danger hover:bg-surface-strong",
        className
      )}
      type={type}
      {...props}
    />
  );
}

export function IconButton({
  label,
  shortcut,
  className,
  children,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  /** Shown in the tooltip ("Details (⌘I)"), so the keyboard way is found by hovering. */
  shortcut?: string;
}) {
  return (
    <button
      aria-label={label}
      className={cx(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-fg transition hover:bg-surface active:scale-95 disabled:opacity-40",
        className
      )}
      title={shortcut ? `${label} (${shortcut})` : label}
      type={type}
      {...props}
    >
      {children}
    </button>
  );
}

export function Modal({
  title,
  onClose,
  children,
  width = 520,
  footer,
}: {
  title?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  footer?: ReactNode;
}) {
  useEscape(onClose);

  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-6">
      <button
        aria-label="Close"
        className="absolute inset-0 cursor-default"
        onClick={onClose}
        type="button"
      />
      <div
        aria-modal
        className="animate-rise bg-raised shadow-float ring-line relative flex max-h-full flex-col overflow-hidden rounded-[22px] ring-1"
        role="dialog"
        style={{ width }}
      >
        <div className="flex h-14 shrink-0 items-center gap-2 px-4">
          <IconButton className="bg-surface" label="Close" onClick={onClose}>
            <X size={16} />
          </IconButton>
          <div className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold">
            {title}
          </div>
          <span className="size-8" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          {children}
        </div>
        {footer ? (
          <div className="border-line shrink-0 border-t px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** An iOS-style grouped list card. */
export function Group({
  title,
  caption,
  children,
}: {
  title?: ReactNode;
  caption?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mt-5 first:mt-0">
      {title ? (
        <h3 className="text-fg-2 mb-1.5 px-3 text-[12px]">{title}</h3>
      ) : null}
      <div className="bg-surface overflow-hidden rounded-2xl">{children}</div>
      {caption ? (
        <p className="text-fg-3 mt-1.5 px-3 text-[12px]">{caption}</p>
      ) : null}
    </section>
  );
}

export function Row({
  children,
  className,
  onClick,
  "data-testid": testId,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  "data-testid"?: string;
}) {
  const classes = cx(
    "flex min-h-11 w-full items-center gap-3 px-3.5 py-2 text-left text-[13.5px] not-last:border-line not-last:border-b",
    onClick && "transition hover:bg-surface-strong",
    className
  );
  return onClick ? (
    <button
      className={classes}
      data-testid={testId}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  ) : (
    <div className={classes} data-testid={testId}>
      {children}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="mt-4 first:mt-0">
      <label
        className="text-fg-2 mb-1.5 block px-1 text-[12.5px] font-medium"
        htmlFor={id}
      >
        {label}
      </label>
      {children(id)}
      {hint ? (
        <p className="text-fg-3 mt-1.5 px-1 text-[12px]">{hint}</p>
      ) : null}
    </div>
  );
}

export const inputClass =
  "selectable h-10 w-full rounded-xl bg-surface px-3.5 text-[13.5px] text-fg outline-none ring-link/60 placeholder:text-fg-3 focus:ring-2";
export const textareaClass =
  "selectable w-full resize-none rounded-xl bg-surface px-3.5 py-2.5 text-[13.5px] text-fg leading-relaxed outline-none ring-link/60 placeholder:text-fg-3 focus:ring-2";

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <button
      aria-checked={checked}
      aria-label={label}
      className={cx(
        "relative h-[26px] w-[44px] shrink-0 rounded-full transition-colors",
        checked ? "bg-success" : "bg-surface-strong"
      )}
      onClick={() => onChange(!checked)}
      role="switch"
      type="button"
    >
      <span
        className={cx(
          "absolute top-[2px] left-[2px] size-[22px] rounded-full bg-white shadow transition-transform",
          checked && "translate-x-[18px]"
        )}
      />
    </button>
  );
}

export function Chip({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cx(
        "inline-block h-[18px] min-w-0 max-w-[150px] shrink truncate rounded-md bg-fg/[0.06] px-1.5 text-[11px] text-fg-2 leading-[18px]",
        className
      )}
    >
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  /** Null shows none picked yet. */
  value: T | null;
  options: { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="bg-surface inline-flex rounded-full p-0.5">
      {options.map((option) => (
        <button
          className={cx(
            "h-7 rounded-full px-3 text-[12.5px] transition",
            option.value === value
              ? "bg-raised font-medium text-fg shadow-sm"
              : "text-fg-2 hover:text-fg"
          )}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
