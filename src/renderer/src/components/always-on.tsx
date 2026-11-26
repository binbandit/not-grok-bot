import { useEffect, useState } from "react";
import { Button, Row, Toggle } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type { LoginItem } from "@/shared/api";

// The team keeps working without the human minding the app: how it shows in
// the window when paused, and its settings in General.

/** The team's mark with its eyes shut, as in the menu bar while paused. */
function SleepingMark() {
  return (
    <svg
      aria-hidden
      className="text-fg-2 shrink-0"
      height={30}
      viewBox="0 0 100 100"
      width={30}
    >
      <mask id="sleeping-mark-eyes">
        <rect fill="#fff" height="100" width="100" />
        <g fill="none" stroke="#000" strokeLinecap="round" strokeWidth="7">
          <path d="M28 48q9 9 18 0" />
          <path d="M54 48q9 9 18 0" />
        </g>
      </mask>
      <path
        d="M53 6c25 1 42 19 41 45-1 27-21 44-47 43C22 93 5 75 6 49 7 24 27 5 53 6Z"
        fill="currentColor"
        mask="url(#sleeping-mark-eyes)"
      />
    </svg>
  );
}

/** Says the team is paused, at the top of the sidebar, until the human resumes it. */
export function PausedBanner() {
  const paused = useStore((state) => state.paused);
  const finishing = useStore((state) =>
    Object.values(state.working).some((bots) => bots.length > 0)
  );
  if (!paused) {
    return null;
  }
  return (
    <div
      className="bg-surface mx-2 mb-2 flex shrink-0 items-center gap-3 rounded-2xl py-2.5 pr-2.5 pl-3"
      data-testid="paused"
    >
      <SleepingMark />
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium">Bots are paused</span>
        <span className="text-fg-2 block truncate text-[12px]">
          {finishing ? "Wrapping up a step" : "Nothing new starts"}
        </span>
      </span>
      <Button
        onClick={() => void api.setPaused(false)}
        size="sm"
        variant="primary"
      >
        Resume
      </Button>
    </div>
  );
}

/** General's "In the background": open at login and keep the Mac awake. */
export function BackgroundSettings() {
  const keepAwake = useStore((state) => state.settings.keepAwake);
  const [login, setLogin] = useState<LoginItem | null>(null);
  useEffect(() => {
    const read = () => void api.loginItem().then(setLogin);
    read();
    // Coming back from System Settings, where the human may have allowed it (or turned it off).
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);

  return (
    <section className="mt-4">
      <h3 className="text-fg-2 mb-1.5 px-1 text-[12.5px] font-medium">
        In the background
      </h3>
      <div className="bg-surface overflow-hidden rounded-2xl">
        <Row>
          <span className="min-w-0 flex-1">
            <span className="block">Open at login</span>
            <span className="text-fg-3 block text-[12px]">
              {login?.needsApproval
                ? "Allow Not Grok Bot in System Settings → Login Items."
                : "Opens in the menu bar, so routines keep running after a restart."}
            </span>
          </span>
          {login?.needsApproval ? (
            <Button onClick={() => void api.openLoginItemsSettings()} size="sm">
              Open
            </Button>
          ) : null}
          <Toggle
            checked={login?.openAtLogin ?? false}
            label="Open at login"
            onChange={(open) => void api.setOpenAtLogin(open).then(setLogin)}
          />
        </Row>
        <Row>
          <span className="min-w-0 flex-1">
            <span className="block">Keep the Mac awake while bots work</span>
            <span className="text-fg-3 block text-[12px]">
              And just before a routine runs. The display can still sleep.
            </span>
          </span>
          <Toggle
            checked={keepAwake}
            label="Keep the Mac awake while bots work"
            onChange={(next) => void api.saveSettings({ keepAwake: next })}
          />
        </Row>
      </div>
      <p className="text-fg-3 mt-1.5 px-1 text-[12px]">
        Bots keep working with the window closed. Not Grok Bot stays in the menu
        bar, where you can see what needs you and pause them all.
      </p>
    </section>
  );
}
