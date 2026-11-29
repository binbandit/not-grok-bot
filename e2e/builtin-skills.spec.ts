import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";

const SCREENSHOTS = process.env.NGB_SCREENSHOTS;
const KITE_LINE = "Kite: Save work with kt";
const ACRE_LINE = "Acre: Open a branch or pull request";

test("bots know Kite and Acre when they're installed, and Settings shows them as built in", async () => {
  // Stand-ins for kt and acre, so the test doesn't depend on what this Mac has.
  const bin = mkdtempSync(join(tmpdir(), "ngb-tools-"));
  for (const program of ["kt", "acre"]) {
    writeFileSync(join(bin, program), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, program), 0o755);
  }
  const { page, gateway, close } = await launchApp({ path: [bin] });
  try {
    await onboard(page, gateway.url);
    const system = gateway.requests
      .at(-1)
      ?.find((message) => message.role === "system");
    const prompt = typeof system?.content === "string" ? system.content : "";
    expect(prompt).toContain(KITE_LINE);
    expect(prompt).toContain(ACRE_LINE);

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Skills" }).click();
    const builtin = page.getByTestId("builtin-skill");
    await expect(builtin).toHaveCount(2);
    await expect(builtin.first()).toContainText("Kite");
    await expect(builtin.first()).toContainText("Built in");
    if (SCREENSHOTS) {
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SCREENSHOTS, "builtin-skills.png") });
    }
  } finally {
    await close();
  }
});
