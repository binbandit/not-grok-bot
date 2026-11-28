import { expect, test } from "bun:test";
import type { ProviderModel } from "@/shared/api";
import {
  backgroundModel,
  lightClaudeModel,
  lightCodexModel,
  lightCopilotModel,
  lightModel,
  modelTradeoff,
  onBalancedModel,
} from "@/shared/models";
import type { Settings } from "@/shared/types";

test("Codex's light model is the one its own words call small or affordable, not superseded", () => {
  // What codex app-server's model/list says today: no sizes, only words.
  const catalog = [
    {
      id: "gpt-6.2-sol",
      displayName: "GPT-6.2-Sol",
      description: "Fast, go-to model for coding and everyday work.",
      upgrade: null,
    },
    {
      id: "gpt-6.2-astra",
      displayName: "GPT-6.2-Astra",
      description:
        "Our most capable model for complex coding and professional work.",
      upgrade: null,
    },
    {
      id: "gpt-6.1-terra",
      displayName: "GPT-6.1 Terra",
      description:
        "Efficient model that excels at visual understanding and computer use.",
      upgrade: null,
    },
    {
      id: "gpt-5.6-luna",
      displayName: "GPT-5.6-Luna",
      description: "Legacy fast model for simpler tasks.",
      upgrade: "gpt-6-sol",
    },
    {
      id: "gpt-6-luna",
      displayName: "GPT-6-Luna",
      description: "Fast and affordable model for easier tasks.",
      upgrade: null,
    },
  ];
  expect(lightCodexModel(catalog)).toBe("gpt-6-luna");
  expect(lightCodexModel(catalog.slice(0, 4))).toBe("gpt-5.6-luna");
  // Older catalogs named them instead.
  expect(
    lightCodexModel([
      { id: "gpt-5-codex", displayName: "gpt-5-codex" },
      { id: "gpt-5-codex-mini", displayName: "gpt-5-codex-mini" },
    ])
  ).toBe("gpt-5-codex-mini");
  expect(lightCodexModel(catalog.slice(0, 3))).toBeUndefined();
});

test("Copilot's light model costs no premium requests, the lightweight kind first", () => {
  expect(
    lightCopilotModel([
      { id: "claude-sonnet", multiplier: 1, category: "versatile" },
      { id: "gpt-4.1", multiplier: 0, category: "versatile" },
      { id: "gpt-5-mini", multiplier: 0, category: "lightweight" },
    ])
  ).toBe("gpt-5-mini");
  expect(
    lightCopilotModel([
      { id: "claude-sonnet", multiplier: 1 },
      { id: "gpt-4.1", multiplier: 0 },
    ])
  ).toBe("gpt-4.1");
  // A plan with nothing included: the cheapest lightweight one.
  expect(
    lightCopilotModel([
      { id: "big", multiplier: 1, category: "powerful" },
      { id: "quick", multiplier: 0.33, category: "lightweight" },
      { id: "quicker", multiplier: 0.25, category: "lightweight" },
    ])
  ).toBe("quicker");
  expect(lightCopilotModel([{ id: "big", multiplier: 1 }])).toBeUndefined();
});

test("Claude's light model is Haiku", () => {
  expect(
    lightClaudeModel([
      { id: "default", label: "Default" },
      { id: "haiku", label: "Haiku" },
    ])
  ).toBe("haiku");
  expect(lightClaudeModel([{ id: "claude-haiku-9", label: "Haiku 9" }])).toBe(
    "claude-haiku-9"
  );
  expect(lightClaudeModel([])).toBe("haiku");
});

const settings: Pick<Settings, "gateway"> = {
  gateway: {
    preset: "custom",
    baseURL: "http://localhost:4000/v1",
    model: "big-model",
    vision: false,
    hasApiKey: false,
  },
};
const listed: ProviderModel[] = [
  { id: "", label: "Codex's default", efforts: ["low", "medium", "high"] },
  { id: "gpt-6-sol", label: "GPT-6-Sol", efforts: ["low", "medium", "high"] },
  { id: "gpt-6-luna", label: "GPT-6-Luna", efforts: ["low"], light: true },
];

test("a light routine runs on the provider's light model at low effort", () => {
  expect(
    lightModel(
      { provider: "codex", model: "gpt-6-sol", effort: "high" },
      settings,
      listed
    )
  ).toEqual({ provider: "codex", model: "gpt-6-luna", effort: "low" });
  // Haiku even before the plan's models are known, with no effort it may not take.
  expect(
    lightModel({ provider: "claude", model: "opus" }, settings, null)
  ).toEqual({ provider: "claude", model: "haiku" });
  // No light model known: the same model, at low effort where it takes one.
  expect(
    lightModel(
      { provider: "copilot", model: "gpt-6-sol", effort: "high" },
      settings,
      listed.filter((model) => !model.light)
    )
  ).toEqual({ provider: "copilot", model: "gpt-6-sol", effort: "low" });
});

test("on the AI gateway it's the light model set in Settings, or the usual one", () => {
  const gateway = { provider: "gateway", model: "big-model" } as const;
  expect(lightModel(gateway, settings, null)).toEqual(gateway);
  expect(
    lightModel(
      gateway,
      { ...settings, gateway: { ...settings.gateway, lightModel: " small " } },
      null
    )
  ).toEqual({ provider: "gateway", model: "small" });
});

test("a team on Claude Code's own pick moves to the balanced model; a real pick stays", () => {
  const onClaude = (model: string) => ({ claude: { model } });
  expect(onBalancedModel(onClaude("default"))?.claude.model).toBe("sonnet");
  expect(onBalancedModel(onClaude("opus"))).toBeNull();
  expect(onBalancedModel(onClaude("sonnet"))).toBeNull();
});

test("the picker says what a model costs next to the others", () => {
  const claude = (id: string, label = id) =>
    modelTradeoff("claude", { id, label });
  expect(claude("opus", "Opus")).toContain("uses your plan fastest");
  expect(claude("sonnet", "Sonnet")).toContain("Balanced");
  expect(claude("default", "Default (recommended)")).toContain("On Max");
  expect(
    modelTradeoff("claude", { id: "haiku", label: "Haiku", light: true })
  ).toContain("quick checks");
  expect(modelTradeoff("copilot", { id: "big", label: "Big (3×)" })).toBe(
    "Each prompt uses 3 premium requests, so save it for hard work."
  );
  expect(modelTradeoff("copilot", { id: "free", label: "Free (0×)" })).toBe(
    "Uses no premium requests."
  );
  // Nothing worth saying is better than a guess.
  expect(
    modelTradeoff("codex", { id: "gpt-6.2-sol", label: "GPT-6.2-Sol" })
  ).toBeNull();
});

test("background work thinks at low effort unless the human picked one", () => {
  expect(backgroundModel({ provider: "codex", model: "" }, listed)).toEqual({
    provider: "codex",
    model: "",
    effort: "low",
  });
  // A pick stands, and a model that takes no effort (or isn't listed yet) is left as it is.
  const picked = { provider: "claude", model: "opus", effort: "high" } as const;
  expect(backgroundModel(picked, listed)).toEqual(picked);
  const unlisted = { provider: "codex", model: "gpt-7" } as const;
  expect(backgroundModel(unlisted, listed)).toEqual(unlisted);
  expect(backgroundModel(unlisted, null)).toEqual(unlisted);
  // No effort to set on the gateway, and none worth setting on Copilot, which bills by the request.
  const gateway = { provider: "gateway", model: "big-model" } as const;
  expect(backgroundModel(gateway, listed)).toEqual(gateway);
  const copilot = { provider: "copilot", model: "" } as const;
  expect(backgroundModel(copilot, listed)).toEqual(copilot);
});
