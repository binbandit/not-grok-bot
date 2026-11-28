import { describe, expect, test } from "bun:test";
import type { ProviderStatus } from "@/shared/api";
import type { Detected } from "@/shared/first-run";
import { backupsFor, bestProvider, foundLine } from "@/shared/first-run";

const ready: ProviderStatus = { state: "ready", account: null, models: [] };
const signedOut: ProviderStatus = { state: "signed-out", hint: "Sign in." };
const missing: ProviderStatus = { state: "missing", hint: "Install it." };
const broken: ProviderStatus = { state: "error", error: "It didn't answer." };

const found = (detected: Partial<Detected>): Detected => ({
  claude: missing,
  codex: missing,
  copilot: missing,
  ...detected,
});

describe("bestProvider", () => {
  test("a signed-in plan wins, Claude first, then ChatGPT, then Copilot", () => {
    expect(bestProvider(found({ claude: ready, copilot: ready }))).toBe(
      "claude"
    );
    expect(bestProvider(found({ codex: ready, copilot: ready }))).toBe("codex");
    // Signed in beats only installed, whatever the order.
    expect(bestProvider(found({ claude: signedOut, copilot: ready }))).toBe(
      "copilot"
    );
  });

  test("with nothing signed in, an installed app that only needs a sign-in", () => {
    expect(bestProvider(found({ codex: signedOut, copilot: broken }))).toBe(
      "codex"
    );
  });

  test("with none of them on this Mac, the AI gateway", () => {
    expect(bestProvider(found({ copilot: broken }))).toBe("gateway");
  });
});

describe("foundLine", () => {
  test("says what's signed in and what bots will think with", () => {
    expect(foundLine(found({ claude: ready }), "claude")).toBe(
      "Claude Code is signed in. Bots will think with your Claude plan."
    );
  });

  test("says where Claude Code reaches Claude when it isn't the plan", () => {
    const gateway: ProviderStatus = { ...ready, via: "llm.corp.example" };
    expect(
      foundLine(found({ claude: gateway, copilot: ready }), "claude")
    ).toBe(
      "Claude Code is set up with llm.corp.example. Bots will think with Claude through it. When it runs out, GitHub Copilot takes over."
    );
  });

  test("names the other signed-in plans that take over", () => {
    const detected = found({ claude: ready, codex: ready, copilot: ready });
    expect(foundLine(detected, "claude")).toBe(
      "Claude Code is signed in. Bots will think with your Claude plan. When it runs out, ChatGPT and GitHub Copilot take over."
    );
    expect(backupsFor(detected, "codex")).toEqual(["claude", "copilot"]);
  });

  test("an app that only needs a sign-in, or none at all", () => {
    // Its sign-in row is the one thing to do, so this doesn't say it again.
    expect(foundLine(found({ codex: signedOut }), "codex")).toBeNull();
    expect(foundLine(found({}), "gateway")).toStartWith(
      "Claude Code, Codex and Copilot CLI aren't on this Mac."
    );
  });
});
