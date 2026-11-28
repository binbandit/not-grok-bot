import { expect, test } from "bun:test";
import { settingsPlaceIn } from "./settings-place";

test("finds the Settings tab a line sends you to", () => {
  expect(
    settingsPlaceIn(
      "No AI gateway is set up yet. Open Settings → Models to connect one."
    )
  ).toBe("models");
  expect(
    settingsPlaceIn("Saved Bell, but it's turned off in Settings → Mods.")
  ).toBe("mods");
  expect(settingsPlaceIn("Your Claude plan's limit is reached.")).toBeNull();
  expect(settingsPlaceIn("Settings → Modsy")).toBeNull();
  expect(
    settingsPlaceIn(
      "Couldn't reach the AI gateway. Check its base URL, that it's running, and that this Mac is online."
    )
  ).toBe("models");
});
