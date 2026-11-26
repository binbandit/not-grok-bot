import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp, onboard } from "./helpers";
import {
  ASK_REPO_CHIEF,
  addProject,
  REPO_CHIEF,
  row,
  scratchRepo,
  send,
} from "./project-helpers";

// Leading repo work at scale: a queue beyond the task bot limit, a sidebar
// that sums up a big batch, merges under the human's policy, and one digest
// per batch instead of a message per task.

const ALLOW_PROJECT = /Allow all commands in/u;
const DIGEST = /Batch done in ngb-repo-\w+: 3 shipped\./u;
const AUTO_MERGED = /^Auto-merged set-[abc]-txt-to · low risk$/u;

/** "Queue these tasks:" and a list item per task. */
const queueMessage = (...tasks: string[]) =>
  `Queue these tasks:\n${tasks.map((task) => `- ${task}`).join("\n")}`;

test("a batch beyond the task bot limit waits in the queue and starts as task bots finish", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    // The chief studied the repo first; its notes go to every task bot.
    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByTestId("repo-notes")).toHaveText(
      "A demo repo. Commit with plain messages."
    );
    await page.getByLabel("Task bots at once").selectOption("2");

    await send(
      page,
      queueMessage(
        'Set a.txt to "a" slowly',
        'Set b.txt to "b"',
        'Set c.txt to "c"'
      )
    );
    await expect(
      page.getByTestId("timeline").getByText("Queued them.")
    ).toBeVisible();
    // Two start; the third waits its turn.
    await expect(row(page, "set-a-txt-to")).toContainText("Working");
    await expect(row(page, "set-b-txt-to")).toContainText("Working");
    const queued = page.locator("[data-queued]");
    await expect(queued).toHaveCount(1);
    await expect(queued).toContainText('Set c.txt to "c"');
    await expect(row(page, "set-c-txt-to")).toHaveCount(0);

    // b asks before its first command. Once it's let through it finishes, and c takes its slot.
    await row(page, "set-b-txt-to").click();
    await page.getByRole("button", { name: ALLOW_PROJECT }).click();
    await expect(row(page, "set-b-txt-to")).toContainText("Ready to merge");
    await expect(row(page, "set-c-txt-to")).toContainText("Ready to merge");
    await expect(queued).toHaveCount(0);
    await expect(row(page, "set-a-txt-to")).toContainText("Working");
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a project with many task bots sums them up in the sidebar until it's opened", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await send(
      page,
      queueMessage(
        ...["a", "b", "c", "d", "e", "f"].map(
          (file) => `Set ${file}.txt to "${file}" slowly`
        )
      )
    );
    // Four work at once (the default), two wait, and it all fits on one line.
    const summary = page.getByTestId("task-summary");
    await expect(summary).toHaveText("4 working · 2 queued");
    await expect(row(page, "set-a-txt-to")).toHaveCount(0);
    await expect(page.locator("[data-queued]")).toHaveCount(0);

    await summary.click();
    await Promise.all(
      ["a", "b", "c", "d"].map((file) =>
        expect(row(page, `set-${file}-txt-to`)).toContainText("Working")
      )
    );
    await expect(page.locator("[data-queued]")).toHaveCount(2);
    // The summary line says it all, so the project's header doesn't repeat it.
    await expect(page.getByText("4 working · 2 queued")).toHaveCount(1);

    await summary.click();
    await expect(row(page, "set-a-txt-to")).toHaveCount(0);
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the chief merges approved work under the human's policy and sends one digest for the batch", async () => {
  const { app, page, gateway, close } = await launchApp();
  const { repo, git } = scratchRepo();
  try {
    await onboard(page, gateway.url);
    await addProject(page, app, repo);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByLabel("Merging").selectOption("approved");
    await page.getByLabel("Commands").selectOption("routine");

    await send(
      page,
      queueMessage(
        'Set a.txt to "a"',
        'Set b.txt to "b"',
        'Set c.txt to "c" carefully'
      )
    );
    const timeline = page.getByTestId("timeline");
    await expect(timeline.getByText("Queued them.")).toBeVisible();
    // Step away from the chief: it works on without you.
    await row(page, "Chief of Staff").click();

    // a and b commit with routine git commands (nothing asks), the chief approves them, and they merge.
    await expect(row(page, "set-a-txt-to")).toHaveCount(0);
    await expect(row(page, "set-b-txt-to")).toHaveCount(0);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("a\n");
    expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("b\n");
    // None of that interrupted you: the chief's chat isn't unread.
    const chief = page
      .locator("[data-conversation]")
      .filter({ hasText: REPO_CHIEF });
    await chief.click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Mark as unread" })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // c runs a command that isn't routine, so it asks. Once allowed, it finishes and merges too.
    await row(page, "set-c-txt-to").click();
    await page.getByRole("button", { name: "Allow once" }).click();
    // Its chat hands over to the chief, where the batch ends in one digest.
    await expect(page.getByTestId("composer")).toHaveAttribute(
      "placeholder",
      ASK_REPO_CHIEF
    );
    await expect(timeline.getByText(AUTO_MERGED)).toHaveCount(3);
    await expect(timeline.getByText(DIGEST)).toHaveCount(1);
    expect(readFileSync(join(repo, "c.txt"), "utf8")).toBe("c\n");
    expect(git("branch", "--list", "ngb/*").trim()).toBe("");
    expect(git("status", "--porcelain").trim()).toBe("");
  } finally {
    await close();
    rmSync(repo, { recursive: true, force: true });
  }
});
