import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";
import { cx } from "@/components/ui";

// One context menu for the whole app, opened from anywhere with `openMenu`.

export type MenuEntry =
  | { label: string; icon?: ReactNode; danger?: boolean; onSelect: () => void }
  | { separator: true };

type MenuState = {
  x: number;
  y: number;
  header?: ReactNode;
  entries: MenuEntry[];
} | null;

const useMenu = create<{ menu: MenuState }>()(() => ({ menu: null }));

export function openMenu(
  event: { clientX: number; clientY: number; preventDefault: () => void },
  entries: MenuEntry[],
  header?: ReactNode
) {
  event.preventDefault();
  useMenu.setState({
    menu: { x: event.clientX, y: event.clientY, entries, header },
  });
}

const close = () => useMenu.setState({ menu: null });

const labelBefore = (entries: MenuEntry[], index: number) => {
  const previous = entries[index - 1];
  return previous && "label" in previous ? previous.label : "start";
};

export function MenuHost() {
  const menu = useMenu((state) => state.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!(menu && ref.current)) {
      return;
    }
    // Keep the menu on screen near the pointer.
    const { width, height } = ref.current.getBoundingClientRect();
    setPosition({
      left: Math.min(menu.x, window.innerWidth - width - 8),
      top: Math.min(menu.y, window.innerHeight - height - 8),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) {
      return;
    }
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  if (!menu) {
    return null;
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/noNoninteractiveElementInteractions: swallows the native menu while ours is open.
    <div
      className="fixed inset-0 z-[60]"
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        aria-label="Close menu"
        className="absolute inset-0 cursor-default"
        onClick={close}
        type="button"
      />
      <div
        className="animate-rise bg-raised shadow-float ring-line absolute min-w-[220px] overflow-hidden rounded-2xl p-1.5 ring-1"
        ref={ref}
        role="menu"
        style={position}
      >
        {menu.header}
        {menu.entries.map((entry, i) =>
          "separator" in entry ? (
            <div
              className="bg-line my-1 h-px"
              key={`separator-after-${labelBefore(menu.entries, i)}`}
            />
          ) : (
            <button
              className={cx(
                "flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13.5px] hover:bg-surface",
                entry.danger ? "text-danger" : "text-fg"
              )}
              key={entry.label}
              onClick={() => {
                close();
                entry.onSelect();
              }}
              role="menuitem"
              type="button"
            >
              <span className="text-fg-2 flex w-4 justify-center">
                {entry.icon}
              </span>
              {entry.label}
            </button>
          )
        )}
      </div>
    </div>
  );
}

export const closeMenu = close;
