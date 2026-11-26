import { expect, test } from "bun:test";
import { plainText, spokenText } from "@/shared/plain-text";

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
  expect(
    plainText("| Name | Role |\n|---|:---:|\n| Ada | Chief |\n\n---\n\nDone")
  ).toBe("Name Role Ada Chief Done");
});

test("spokenText pauses between blocks and skips code", () => {
  expect(
    spokenText(
      [
        "## Plan",
        "Ship it by **Friday**,",
        "then rest",
        "",
        "- Buy milk",
        "- Call [Sam](https://sam.dev)!",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "| Name | Role |",
        "|---|---|",
        "| Ada | Chief |",
      ].join("\n")
    )
  ).toBe(
    "Plan. Ship it by Friday, then rest. Buy milk. Call Sam! Name Role. Ada Chief."
  );
});
