import { expect, test } from "bun:test";
import { plainText } from "@/shared/plain-text";

test("plainText flattens chat markdown for previews", () => {
  expect(
    plainText(
      "Got it - I'll treat you as **vegetarian**.\n\nI set a routine for *Sundays*."
    )
  ).toBe("Got it - I'll treat you as vegetarian. I set a routine for Sundays.");
  expect(
    plainText("## Plan\n- [Docs](https://x.dev) and `code`\n> quoted")
  ).toBe("Plan Docs and code quoted");
  expect(plainText("snake_case_name stays")).toBe("snake_case_name stays");
});
