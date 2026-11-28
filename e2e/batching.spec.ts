import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import { addProject, row, scratchRepo, send } from "./project-helpers";

// Every model call carries the whole prompt, so the team spends as few as the
// work allows: read-only work goes in one step, reports that land while a
// chief is busy fold into one turn, and thanks wake nobody.

type Message = { role: string; content?: unknown };

const REPORTED = 'reported "done"';
const REPORTING = /Task bot (?<name>\S+) reported "done"/gu;
const ONE_READY = /^set-\w-txt-to is ready to merge\.$/u;
const TWO_READY = /^set-\w-txt-to, set-\w-txt-to are ready to merge\.$/u;

/** The text of a request's latest message from the app (a user line or a tool result). */
function lastText(messages: Message[]) {
  const content = messages.at(-1)?.content;
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

test("a bot reads several files and runs several read-only commands in a step each, without asking", async () => {
  const { page, gateway, dataDir, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    const folder = join(dataDir, "Computer");
    writeFileSync(join(folder, "a.md"), "Alpha notes\n");
    writeFileSync(join(folder, "b.md"), "Beta notes\n");

    const before = gateway.requests.length;
    await send(page, "Look over the notes");
    await expect(
      page.getByTestId("timeline").getByText("Looked them over.")
    ).toBeVisible();

    // Two tool steps and the reply: three model calls for three files and two commands.
    const calls = gateway.requests.slice(before);
    expect(calls).toHaveLength(3);
    const [, read, ran] = calls.map(lastText);
    expect(read).toContain("=== a.md ===\nAlpha notes");
    expect(read).toContain("=== b.md ===\nBeta notes");
    // A file that isn't there doesn't spoil the rest.
    expect(read).toContain("=== missing.md ===\nCouldn't read it");
    expect(ran).toContain("$ ls\n");
    expect(ran).toContain("$ cat b.md\nBeta notes");
    // Both only look in the bot's own folder, so nothing asked.
    await expect(page.getByRole("button", { name: "Allow once" })).toHaveCount(
      0
    );

    // Edits to one file go in one step, in order, and one that misses says what got in.
    await send(page, "Tidy the notes");
    await expect(
      page.getByTestId("timeline").getByText("Tidied them.")
    ).toBeVisible();
    expect(readFileSync(join(folder, "a.md"), "utf8")).toBe("First points\n");
    expect(lastText(gateway.requests.at(-1) ?? [])).toBe(
      "Edit 3 of 3 didn't apply: old_text wasn't found. Read the file again and copy the snippet exactly. The first 2 are in."
    );
  } finally {
    await close();
  }
});

test("thanks between bots are delivered without waking anyone", async () => {
  const { page, gateway, close } = await launchApp();
  try {
    await onboard(page, gateway.url);
    await page.getByRole("button", { name: "New chat (⌘N)" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Researcher" })
      .click();
    await expect(row(page, "Researcher")).toContainText("What should I start");

    await row(page, "Chief of Staff").click();
    const before = gateway.requests.length;
    await send(page, "Thank the Researcher");
    await expect(
      page.getByTestId("timeline").getByText("Thanked them.")
    ).toBeVisible();
    // The Chief of Staff's call and its reply; the Researcher never thought about it.
    expect(gateway.requests.slice(before)).toHaveLength(2);
    expect(lastText(gateway.requests.at(-1) ?? [])).toContain(
      "doesn't need to answer that"
    );
    // It's in the Researcher's chat all the same.
    await row(page, "Researcher").click();
    await expect(
      page.getByTestId("timeline").getByText("Thanks!")
    ).toBeVisible();
  } finally {
    await close();
  }
});

test("reports that land while the chief is busy fold into its next turn", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByLabel("Commands").selectOption("allow");

    // The chief's first review takes a while, so the other reports land meanwhile.
    const release = gateway.pause(REPORTED);
    await send(
      page,
      'Queue these tasks:\n- Set a.txt to "a"\n- Set b.txt to "b"\n- Set c.txt to "c"'
    );
    await expect(
      page.getByTestId("timeline").getByText("Queued them.")
    ).toBeVisible();
    // All three reported while the chief was still on the first.
    await Promise.all(
      ["a", "b", "c"].map((file) =>
        expect(row(page, `set-${file}-txt-to`)).toContainText("Ready to merge")
      )
    );
    release();
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText(ONE_READY)).toBeVisible();
    await expect(timeline.getByText(TWO_READY)).toBeVisible();

    // Two turns for three reports: the first, and one for the two that came meanwhile.
    const turns = gateway.requests
      .filter((messages) => messages.at(-1)?.role === "user")
      .map(lastText)
      .filter((text) => text.includes(REPORTED))
      .map((text) =>
        [...text.matchAll(REPORTING)].map((match) => match.groups?.name)
      );
    expect(turns).toHaveLength(2);
    expect(turns[1]).toHaveLength(2);
    expect(turns.flat().toSorted()).toEqual([
      "set-a-txt-to",
      "set-b-txt-to",
      "set-c-txt-to",
    ]);
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});
