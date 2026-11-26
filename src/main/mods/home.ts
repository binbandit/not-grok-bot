import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildGuide, cssVariables } from "@/mods/guide";
// Shipped as written: the types mods get are the ones the app is checked against.
import ngbTypes from "@/shared/ngb.d.ts?raw";
// The guide lists the app's real color tokens, read from its stylesheet at build time.
import appStyles from "../../renderer/src/styles.css?raw";

// The home folder (~/.config/not-grok-bot) is the app's interface as files:
// AGENTS.md and ngb.d.ts tell people and their agents what's possible,
// theme.css and mods/ are where they change it.

/** NGB_HOME points the app at another home folder (tests use a temporary one). */
export const homeFolder = () =>
  process.env.NGB_HOME || join(homedir(), ".config", "not-grok-bot");

const THEME_TEMPLATE = `/*
  theme.css: your own styles for Not Grok Bot, applied over the app's own.
  Saves apply at once. AGENTS.md in this folder lists the colors to change.
  Hold Option while opening the app to start without this file.

  For example, a warmer look:

  :root {
    --bg: #fbf7f0;
    --bubble-user: #d9622b;
  }
*/
`;

const errorCode = (error: unknown) => (error as { code?: string } | null)?.code;

/**
 * Rewrites AGENTS.md and ngb.d.ts for this version, and creates mods/ and an
 * empty theme.css when they're missing. AGENTS.local.md is the person's and
 * is never touched.
 */
export async function prepareHome(home: string, version: string) {
  await mkdir(join(home, "mods"), { recursive: true });
  const guide = buildGuide({
    version,
    node: process.versions.node,
    home,
    cssVariables: cssVariables(appStyles),
  });
  await Promise.all([
    writeFile(join(home, "AGENTS.md"), guide),
    writeFile(join(home, "ngb.d.ts"), ngbTypes),
    writeFile(join(home, "theme.css"), THEME_TEMPLATE, { flag: "wx" }).catch(
      (error: unknown) => {
        if (errorCode(error) !== "EEXIST") {
          throw error;
        }
      }
    ),
  ]);
}

/** NSEventModifierFlagOption: bit 19 of NSEvent.modifierFlags. */
const OPTION_KEY = 2 ** 19;
const KEY_CHECK_MS = 2000;

/**
 * Safe mode: NGB_SAFE_MODE=1, or Option held down as the app opens.
 * NGB_SAFE_MODE=0 skips the key check. Node can't see the keyboard, so AppKit
 * is asked through osascript; call this as early as possible.
 */
export function safeModeRequested(): Promise<boolean> {
  const forced = process.env.NGB_SAFE_MODE;
  if (forced === "1" || forced === "0") {
    return Promise.resolve(forced === "1");
  }
  if (process.platform !== "darwin") {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        'ObjC.import("AppKit"); $.NSEvent.modifierFlags',
      ],
      { timeout: KEY_CHECK_MS },
      (error, stdout) =>
        // biome-ignore lint/suspicious/noBitwiseOperators: modifier flags are a bit mask.
        resolve(!error && (Number(stdout.trim()) & OPTION_KEY) !== 0)
    );
  });
}
