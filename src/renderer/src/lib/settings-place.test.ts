import { expect, test } from "bun:test";
import { fixIn } from "./settings-place";

test("finds where a line sends you to fix it", () => {
  expect(
    fixIn("No AI gateway is set up yet. Open Settings → Models to connect one.")
  ).toEqual({ tab: "models", where: "Settings → Models", label: "Fix it" });
  expect(
    fixIn("Saved Bell, but it's turned off in Settings → Mods.")?.tab
  ).toBe("mods");
  expect(
    fixIn(
      "Couldn't reach the AI gateway. Check its base URL, that it's running, and that this Mac is online."
    )?.tab
  ).toBe("models");
  expect(
    fixIn("Your Claude plan's limit is reached. It resets at 4:30 PM.")
  ).toEqual({
    tab: "models",
    where: "Settings → Models",
    label: "Use another plan",
  });
  expect(fixIn("Settings → Modsy")).toBeNull();
  expect(fixIn("Couldn't open the file.")).toBeNull();
});
