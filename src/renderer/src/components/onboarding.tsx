import { ChevronLeft, ChevronRight, FolderGit2 } from "lucide-react";
import { useEffect, useState } from "react";
import { MarkGlyph } from "@/components/mark";
import { ModelsSetup } from "@/components/models";
import { addProject, hireTemplate } from "@/components/new-chat";
import { Button, cx, Field, IconButton, inputClass } from "@/components/ui";
import { api } from "@/lib/bridge";
import { actions, useStore } from "@/lib/store";
import type { Detected } from "@/shared/first-run";
import { backupsFor } from "@/shared/first-run";
import { BOT_TEMPLATES } from "@/shared/templates";
import type { Mark } from "@/shared/types";

// Marks drifting around the welcome screen. Positions are % of the window.
const FLOATING: {
  mark: Mark;
  size: number;
  left: number;
  top: number;
  tilt: number;
  delay: number;
}[] = [
  {
    mark: { color: "green", shape: "cloud" },
    size: 92,
    left: 17,
    top: 13,
    tilt: -6,
    delay: 0,
  },
  {
    mark: { color: "pink", shape: "circle" },
    size: 62,
    left: 63,
    top: 17,
    tilt: 8,
    delay: 0.6,
  },
  {
    mark: { color: "purple", shape: "drop" },
    size: 58,
    left: 6,
    top: 38,
    tilt: -10,
    delay: 1.2,
  },
  {
    mark: { color: "brown", shape: "circle" },
    size: 70,
    left: 88,
    top: 31,
    tilt: 6,
    delay: 0.3,
  },
  {
    mark: { color: "amber", shape: "blob" },
    size: 104,
    left: -2,
    top: 58,
    tilt: 0,
    delay: 0.9,
  },
  {
    mark: { color: "red", shape: "circle" },
    size: 96,
    left: 93,
    top: 55,
    tilt: -4,
    delay: 1.5,
  },
  {
    mark: { color: "blue", shape: "square" },
    size: 66,
    left: 12,
    top: 77,
    tilt: 4,
    delay: 0.4,
  },
  {
    mark: { color: "orange", shape: "hexagon" },
    size: 84,
    left: 57,
    top: 63,
    tilt: -8,
    delay: 1.1,
  },
  {
    mark: { color: "teal", shape: "circle" },
    size: 60,
    left: 80,
    top: 79,
    tilt: 10,
    delay: 0.7,
  },
  {
    mark: { color: "black", shape: "pill" },
    size: 74,
    left: 37,
    top: 8,
    tilt: -3,
    delay: 1.8,
  },
  {
    mark: { color: "gray", shape: "triangle" },
    size: 52,
    left: 74,
    top: 4,
    tilt: 12,
    delay: 2.1,
  },
];

function Welcome({ onNext }: { onNext: () => void }) {
  return (
    <div className="relative flex h-full flex-col items-center overflow-hidden">
      {FLOATING.map(({ mark, size, left, top, tilt, delay }) => (
        <span
          className="pointer-events-none absolute"
          key={`${mark.color}-${mark.shape}`}
          style={{
            left: `${left}%`,
            top: `${top}%`,
            ["--tilt" as string]: `${tilt}deg`,
            animation: `float ${5 + (delay % 2)}s ${delay}s ease-in-out infinite`,
          }}
        >
          <MarkGlyph mark={mark} size={size} />
        </span>
      ))}
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <h1 className="text-[44px] font-semibold tracking-[-0.03em]">
          Not Grok Bot
        </h1>
        <p className="text-fg-2 mt-2 max-w-[320px] text-[15px] leading-snug text-balance">
          Your team of always-on agents that finish the work.
        </p>
      </div>
      <div className="w-full max-w-[380px] pb-14">
        <Button className="w-full" onClick={onNext} size="lg" variant="primary">
          Get started
        </Button>
        <p className="text-fg-3 mt-3 text-center text-[12px] text-balance">
          Works with your Claude, ChatGPT or GitHub Copilot plan, or any AI
          gateway.
        </p>
      </div>
    </div>
  );
}

/**
 * Claude Code, Codex and Copilot CLI on this Mac, and whether each is signed
 * in; null until known. Looking starts on the welcome screen, so it's usually
 * done by the time the human gets to picking.
 */
function useDetected() {
  const [detected, setDetected] = useState<Detected | null>(null);
  useEffect(() => {
    void api.detectProviders().then(setDetected);
  }, []);
  return detected;
}

function ConnectGateway({
  detected,
  onNext,
}: {
  detected: Detected | null;
  onNext: () => void;
}) {
  // The name the app already has (your GitHub name, say) until you type your own.
  const known = useStore((state) => state.settings.userName);
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? known;
  return (
    <div className="flex h-full flex-col items-center overflow-y-auto">
      <div className="w-full max-w-[520px] py-16">
        <h1 className="text-center text-[28px] font-semibold tracking-[-0.02em]">
          Connect your AI
        </h1>
        <p className="text-fg-2 mx-auto mt-2 max-w-[400px] text-center text-[14px]">
          Your bots think with your Claude, ChatGPT or GitHub Copilot plan, or
          any AI gateway you already use: OpenAI, OpenRouter, Portkey, Vercel,
          Ollama and more.
        </p>
        <div className="mt-8">
          <Field label="What should your bots call you?">
            {(id) => (
              <input
                autoFocus
                className={inputClass}
                id={id}
                onChange={(event) => setTyped(event.target.value)}
                placeholder="Your name"
                value={name}
              />
            )}
          </Field>
          <div className="mt-6">
            <ModelsSetup
              detected={detected}
              onSaved={(provider) => {
                void api.saveSettings({
                  userName: name.trim(),
                  // The other plans signed in here keep the team working when this one runs out.
                  fallback: detected ? backupsFor(detected, provider) : [],
                });
                onNext();
              }}
              submitLabel="Continue"
            />
          </div>
          <button
            className="text-fg-3 hover:text-fg-2 mx-auto mt-6 block text-[12.5px]"
            onClick={() => {
              void api.saveSettings({ userName: name.trim() });
              onNext();
            }}
            type="button"
          >
            Set this up later
          </button>
        </div>
      </div>
    </div>
  );
}

function MeetFirstBot() {
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const template = BOT_TEMPLATES[index] ?? BOT_TEMPLATES[0];
  const step = (delta: number) =>
    setIndex(
      (current) =>
        (current + delta + BOT_TEMPLATES.length) % BOT_TEMPLATES.length
    );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") {
        step(1);
      }
      if (event.key === "ArrowLeft") {
        step(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!template) {
    return null;
  }
  return (
    <div className="flex h-full flex-col items-center">
      <h1 className="mt-20 text-[26px] font-semibold tracking-[-0.02em]">
        Meet your first bot
      </h1>
      <div className="flex flex-1 items-center gap-10">
        <IconButton
          className="bg-surface size-10"
          label="Previous"
          onClick={() => step(-1)}
        >
          <ChevronLeft size={18} />
        </IconButton>
        <div
          className="flex w-[340px] flex-col items-center text-center"
          key={template.name}
        >
          <div className="animate-rise">
            <MarkGlyph mark={template.mark} size={176} />
          </div>
          <div className="mt-8 text-[19px] font-semibold">{template.name}</div>
          <p className="text-fg-2 mt-1.5 text-[13.5px]">{template.blurb}</p>
        </div>
        <IconButton
          className="bg-surface size-10"
          label="Next"
          onClick={() => step(1)}
        >
          <ChevronRight size={18} />
        </IconButton>
      </div>
      <div className="mb-6 flex gap-1.5">
        {BOT_TEMPLATES.map((candidate, i) => (
          <button
            aria-label={candidate.name}
            className={cx(
              "size-1.5 rounded-full transition",
              i === index ? "bg-fg" : "bg-fg-3/50"
            )}
            key={candidate.name}
            onClick={() => setIndex(i)}
            type="button"
          />
        ))}
      </div>
      <div className="w-full max-w-[380px] pb-12">
        <Button
          className="w-full"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await api.saveSettings({ onboarded: true });
            await hireTemplate(template);
          }}
          size="lg"
          variant="primary"
        >
          Start chat
        </Button>
        <button
          className="text-fg-2 hover:text-fg mx-auto mt-3 block text-[13.5px]"
          onClick={async () => {
            await api.saveSettings({ onboarded: true });
            actions.openModal({ kind: "create-bot" });
          }}
          type="button"
        >
          Create my own
        </button>
        <button
          className="text-fg-3 hover:text-fg-2 mx-auto mt-1.5 flex items-center gap-1.5 text-[12.5px]"
          onClick={async () => {
            if (await addProject()) {
              await api.saveSettings({ onboarded: true });
            }
          }}
          type="button"
        >
          <FolderGit2 size={13} /> Or start with a git repo
        </button>
      </div>
    </div>
  );
}

export function Onboarding() {
  const [step, setStep] = useState<"welcome" | "gateway" | "bot">("welcome");
  const detected = useDetected();
  return (
    <main className="bg-bg relative h-full">
      <div className="drag absolute inset-x-0 top-0 z-10 h-10" />
      {step === "welcome" && <Welcome onNext={() => setStep("gateway")} />}
      {step === "gateway" && (
        <ConnectGateway detected={detected} onNext={() => setStep("bot")} />
      )}
      {step === "bot" && <MeetFirstBot />}
    </main>
  );
}
