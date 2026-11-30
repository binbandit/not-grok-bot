import Link from "next/link";
import type { CSSProperties } from "react";
import type { Mark } from "@/components/mark";
import { MarkGlyph } from "@/components/mark";
import { Screenshot } from "@/components/screenshot";
import { repoUrl } from "@/lib/shared";

// The marks drifting around the title, as on the app's welcome screen.
const FLOATING: {
  mark: Mark;
  size: number;
  left: number;
  top: number;
  tilt: number;
  delay: number;
}[] = [
  {
    mark: { color: "orange", shape: "drop" },
    size: 64,
    left: 8,
    top: 18,
    tilt: -8,
    delay: 0,
  },
  {
    mark: { color: "purple", shape: "blob" },
    size: 52,
    left: 84,
    top: 12,
    tilt: 6,
    delay: 1.2,
  },
  {
    mark: { color: "teal", shape: "circle" },
    size: 44,
    left: 14,
    top: 70,
    tilt: 10,
    delay: 0.6,
  },
  {
    mark: { color: "pink", shape: "square" },
    size: 40,
    left: 80,
    top: 64,
    tilt: -6,
    delay: 1.8,
  },
  {
    mark: { color: "amber", shape: "hexagon" },
    size: 34,
    left: 92,
    top: 38,
    tilt: 4,
    delay: 0.9,
  },
  {
    mark: { color: "blue", shape: "pill" },
    size: 46,
    left: 2,
    top: 44,
    tilt: -4,
    delay: 1.5,
  },
];

const SECTIONS = [
  {
    title: "Get started",
    body: "Install the app, connect the plan you already pay for, and meet your first bot.",
    href: "/docs/start/install",
  },
  {
    title: "Lead a repo",
    body: "Add a git repo. Its chief plans the work, runs task bots and merges what your policy allows.",
    href: "/docs/projects",
  },
  {
    title: "Make it yours",
    body: "Restyle the app, give bots new tools, share bots as files, and reach them from the terminal.",
    href: "/docs/mods",
  },
  {
    title: "Work on the app",
    body: "How it's built, how a turn runs, and how to test a change before you send it.",
    href: "/docs/develop",
  },
];

export default function HomePage() {
  return (
    <main className="flex flex-1 flex-col">
      <section className="relative mx-auto flex w-full max-w-5xl flex-col items-center overflow-hidden px-6 pt-24 pb-16 text-center">
        {FLOATING.map(({ mark, size, left, top, tilt, delay }) => (
          <span
            aria-hidden
            className="float pointer-events-none absolute hidden opacity-90 sm:block"
            key={`${mark.color}-${mark.shape}`}
            style={
              {
                left: `${left}%`,
                top: `${top}%`,
                "--tilt": `${tilt}deg`,
                animation: `float ${5 + (delay % 2)}s ${delay}s ease-in-out infinite`,
              } as CSSProperties
            }
          >
            <MarkGlyph mark={mark} size={size} />
          </span>
        ))}
        <h1 className="text-5xl font-semibold tracking-[-0.03em] sm:text-6xl">
          Not Grok Bot
        </h1>
        <p className="text-fd-muted-foreground mt-4 max-w-xl text-lg text-balance">
          AI teammates you message like coworkers. Each one has a job, a
          computer of its own, memory and routines, and anything risky waits for
          your OK.
        </p>
        <p className="text-fg-3 mt-2 max-w-xl text-sm text-balance">
          On your Claude, ChatGPT or GitHub Copilot plan, or any AI gateway. A
          Mac app, and your data stays on it.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link
            className="bg-fd-foreground text-fd-background rounded-full px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-85"
            href="/docs"
          >
            Read the docs
          </Link>
          <a
            className="bg-fd-muted text-fd-foreground hover:bg-fd-accent rounded-full px-5 py-2.5 text-sm font-medium transition-colors"
            href={repoUrl}
          >
            View on GitHub
          </a>
        </div>
      </section>

      <section className="mx-auto w-full max-w-5xl px-6">
        <Screenshot
          alt="A project chief's morning standup, with the team and its repos in the sidebar"
          name="hero"
        />
      </section>

      <section className="mx-auto grid w-full max-w-5xl gap-3 px-6 pt-6 pb-24 sm:grid-cols-2">
        {SECTIONS.map((section) => (
          <Link
            className="bg-fd-card border-fd-border hover:bg-fd-muted rounded-2xl border p-5 transition-colors"
            href={section.href}
            key={section.title}
          >
            <h2 className="font-semibold">{section.title}</h2>
            <p className="text-fd-muted-foreground mt-1 text-sm">
              {section.body}
            </p>
          </Link>
        ))}
      </section>
    </main>
  );
}
