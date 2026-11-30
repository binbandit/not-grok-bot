import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Api } from "@/shared/api";
import type { Mark, Snapshot } from "@/shared/types";
import { launchApp, onboard, pickMenu } from "./helpers";
import type { Reply } from "./mock-gateway";
import { row } from "./project-helpers";

// The screenshots in the README and on the docs site (which copies them from
// .github/assets/), run by `just screenshots`, never by the gate.
// One scene is built through the app's own API on a throwaway profile, with
// the mock gateway scripted to answer like a real team: Sam leads a few
// teammates and two repos, whose chiefs run task bots. Each test below takes
// one screenshot of it in light and dark, framed like a Mac window, into
// .github/assets/. To add one, write a function that sets up the view and
// calls snap, and a test that runs it.

const ASSETS = join(import.meta.dirname, "..", ".github", "assets");
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/**
 * The scene happens in one week, Monday to Wednesday morning, whenever it's
 * run, so weekdays and times read the same in every screenshot.
 */
const WEDNESDAY = new Date(2026, 10, 25).getTime();
const DAY = 86_400_000;
/** A moment of the scene's week, by days before Wednesday and the time on the clock. */
const at = (daysBefore: number, hours: number, minutes: number) =>
  WEDNESDAY - daysBefore * DAY + (hours * 60 + minutes) * 60_000;

type Stage = Awaited<ReturnType<typeof launchApp>> & {
  /** Scripts the model's replies to prompts that mention `phrase`. */
  script: (phrase: string, plan: Reply[]) => void;
  /** The storefront chief's chat, where the standup lands. */
  chief: string;
};

type Bridge = {
  ngb: { invoke: (method: string, ...args: unknown[]) => Promise<unknown> };
};

/** Calls the app's API the way its window does. */
function call<K extends keyof Api>(
  page: Page,
  method: K,
  ...args: Parameters<Api[K]>
) {
  return page.evaluate(
    ([name, rest]) =>
      (globalThis as unknown as Bridge).ngb.invoke(name, ...rest),
    [method, args] as const
  ) as ReturnType<Api[K]>;
}

/** Sends a chat a message as Sam, the way the composer does. */
const say = (page: Page, conversationId: string, text: string) =>
  call(page, "send", conversationId, { text, attachments: [] });

/**
 * Waits for a bot's finished reply in a chat that includes `text`, so it
 * lands before the clock moves on.
 */
const replied = (page: Page, conversationId: string, text: string) =>
  expect
    .poll(async () =>
      (await call(page, "listItems", conversationId)).some(
        (item) =>
          item.kind === "bot" && !item.streaming && item.text.includes(text)
      )
    )
    .toBe(true);

/** Waits until the app's state passes `check`. */
const until = (page: Page, check: (snapshot: Snapshot) => boolean) =>
  expect
    .poll(async () => check(await call(page, "bootstrap")), { timeout: 60_000 })
    .toBe(true);

/**
 * Sets the main process's clock to `time`, from where it runs on, so what the
 * team does lands on the scene's week. Timers keep real time.
 */
function setClock(app: ElectronApplication, time: number) {
  return app.evaluate((_, to) => {
    const clock = globalThis as typeof globalThis & {
      RealDate?: DateConstructor;
    };
    clock.RealDate ??= Date;
    const Real = clock.RealDate;
    const offset = to - Real.now();
    globalThis.Date = new Proxy(Real, {
      construct: (target, args, newTarget) =>
        Reflect.construct(
          target,
          args.length === 0 ? [Real.now() + offset] : args,
          newTarget
        ),
      get: (target, key, receiver) =>
        key === "now"
          ? () => Real.now() + offset
          : Reflect.get(target, key, receiver),
    });
  }, time);
}

/** Where the scene's repos live, removed with the app's data when it's done. */
const repos: string[] = [];

/** A git repo named `name` with these files, in its own temporary folder. */
function makeRepo(name: string, files: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), "ngb-scene-"));
  repos.push(folder);
  const repo = join(folder, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Sam", "-c", "user.email=sam@example.com", ...args],
      { cwd: repo }
    );
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "First commit");
  return repo;
}

const packageJson = (name: string, scripts: Record<string, string>) =>
  `${JSON.stringify({ name, private: true, scripts }, null, 2)}\n`;

/** Adds a repo as a project; its chief studies it and says `hello`. */
async function addProject(stage: Stage, repo: string, hello: string) {
  const name = repo.split("/").at(-1) ?? "";
  stage.script(`as the chief of ${name}`, [
    {
      tool: "read_file",
      args: { path: "README.md", more_paths: ["package.json"] },
    },
    {
      tool: "save_repo_notes",
      args: {
        notes:
          "Bun and TypeScript. Test with bun test, typecheck with bun run typecheck. Keep changes small, with a test for each fix.",
      },
    },
    { text: hello },
  ]);
  await stage.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [path] });
  }, repo);
  const added = await call(stage.page, "addProject");
  if (!(added && "conversationId" in added)) {
    throw new Error(`Couldn't add ${name}`);
  }
  await until(stage.page, ({ conversations }) =>
    conversations.some(
      ({ id, preview }) => id === added.conversationId && preview === hello
    )
  );
  const { projects } = await call(stage.page, "bootstrap");
  const found = projects.find((each) => each.name === name);
  if (!found) {
    throw new Error(`No project for ${name}`);
  }
  return { chat: added.conversationId, project: found };
}

/** Says yes to what's waiting for Sam's OK in a chat. */
async function allow(page: Page, conversationId: string) {
  await expect
    .poll(async () =>
      (await call(page, "listItems", conversationId)).some(
        (item) => item.kind === "approval" && item.status === "pending"
      )
    )
    .toBe(true);
  const items = await call(page, "listItems", conversationId);
  const pending = items.find(
    (item) => item.kind === "approval" && item.status === "pending"
  );
  if (pending) {
    await call(page, "resolveApproval", pending.id, "once");
  }
}

const commit = (message: string): Reply => ({
  tool: "run_command",
  args: {
    command: "git add -A",
    more_commands: [`git commit -m '${message}'`],
  },
});

/** The week's list for storefront, and how each task bot goes about its task. */
const STOREFRONT_TASKS = [
  {
    name: "coupon-rounding",
    task: "Coupon totals are a cent short\n\nA 15% coupon on $12.50 charges $10.62, not $10.63. Round to the nearest cent.",
    plan: [
      // A moment to start with, so it gets its look before it merges and retires.
      {
        tool: "read_file",
        args: { path: "src/pricing/coupons.ts" },
        delayMs: 2000,
      },
      {
        tool: "write_file",
        args: {
          path: "src/pricing/coupons.ts",
          content:
            "export const applyCoupon = (cents: number, percent: number) =>\n  Math.round(cents * (1 - percent / 100));\n",
        },
      },
      {
        tool: "write_file",
        args: {
          path: "src/pricing/coupons.test.ts",
          content:
            'import { expect, test } from "bun:test";\nimport { applyCoupon } from "./coupons";\n\ntest("rounds to the nearest cent", () => {\n  expect(applyCoupon(1250, 15)).toBe(1063);\n});\n',
        },
      },
      { tool: "run_command", args: { command: "bun test src/pricing" } },
      commit("Round coupon totals to the nearest cent"),
      {
        tool: "report_to_chief",
        args: {
          status: "done",
          summary:
            "Coupon totals round to the nearest cent now, not down. Added a test for $12.50 at 15% off, and bun test passes.",
        },
      },
    ],
  },
  {
    name: "csv-order-export",
    task: "Export orders as CSV\n\nFrom the admin orders page: one row per order, totals in dollars.",
    plan: [
      // It finishes after coupon-rounding, so the chief hears from one at a time.
      {
        tool: "read_file",
        args: { path: "src/orders/export.ts" },
        delayMs: 6000,
      },
      {
        tool: "write_file",
        args: {
          path: "src/orders/export.ts",
          content:
            // biome-ignore lint/suspicious/noTemplateCurlyInString: the template literal is the code the task bot writes.
            'type Order = { id: string; placedAt: string; cents: number };\n\nconst dollars = (cents: number) => (cents / 100).toFixed(2);\n\n/** One row per order, read in pages of 500 so big shops never time out. */\nexport async function* exportOrders(\n  page: (after: string | null) => Promise<Order[]>\n) {\n  yield "id,placed_at,total\\n";\n  let after: string | null = null;\n  for (;;) {\n    const orders = await page(after);\n    if (orders.length === 0) {\n      return;\n    }\n    for (const order of orders) {\n      yield `${order.id},${order.placedAt},${dollars(order.cents)}\\n`;\n    }\n    after = orders.at(-1)?.id ?? null;\n  }\n}\n',
        },
      },
      {
        tool: "write_file",
        args: {
          path: "src/orders/export.test.ts",
          content:
            'import { expect, test } from "bun:test";\nimport { exportOrders } from "./export";\n\ntest("one row per order, in dollars", async () => {\n  const pages = [[{ id: "a1", placedAt: "2026-11-24", cents: 1063 }], []];\n  const rows = await Array.fromAsync(exportOrders(async () => pages.shift() ?? []));\n  expect(rows).toEqual(["id,placed_at,total\\n", "a1,2026-11-24,10.63\\n"]);\n});\n',
        },
      },
      { tool: "run_command", args: { command: "bun test src/orders" } },
      commit("Export orders as CSV"),
      {
        tool: "report_to_chief",
        args: {
          status: "done",
          summary:
            "Orders export as CSV from the admin page: one row per order, totals in dollars. It reads orders in pages of 500, so big shops don't time out. Tests pass.",
        },
      },
    ],
  },
  {
    name: "cart-test-flake",
    task: "Cart test flakes on CI\n\nThe cart expiry test fails about once a day.",
    plan: [
      {
        tool: "read_file",
        args: { path: "src/cart/cart.ts" },
        delayMs: 11_000,
      },
      { tool: "run_command", args: { command: "bun test src/cart" } },
      {
        tool: "report_to_chief",
        args: {
          status: "blocked",
          summary:
            "Should signed-out carts keep items for 7 days or 30? The fix depends on it.",
        },
      },
    ],
  },
  {
    name: "checkout-retries",
    task: "Checkout retries a failed payment forever\n\nRetry only timeouts, 429s and 5xx, at most 3 times with backoff, with one idempotency key per order.",
    plan: [
      { tool: "read_file", args: { path: "src/checkout/charge.ts" } },
      {
        tool: "write_file",
        args: {
          path: "src/checkout/charge.ts",
          content:
            "const RETRYABLE = new Set([408, 429, 502, 503, 504]);\nconst ATTEMPTS = 3;\n\n/** Charges once per order: every attempt sends the same idempotency key. */\nexport async function charge(\n  attempt: (key: string) => Promise<Response>,\n  key: string\n) {\n  for (let n = 1; ; n++) {\n    const response = await attempt(key);\n    if (response.ok || !RETRYABLE.has(response.status) || n === ATTEMPTS) {\n      return response;\n    }\n    await Bun.sleep(100 * 2 ** n);\n  }\n}\n",
        },
      },
      {
        tool: "write_file",
        args: {
          path: "src/checkout/charge.test.ts",
          content:
            'import { expect, test } from "bun:test";\nimport { charge } from "./charge";\n\nconst answering = (status: number) => {\n  const keys: string[] = [];\n  const attempt = async (key: string) => {\n    keys.push(key);\n    return new Response(null, { status });\n  };\n  return { attempt, keys };\n};\n\ntest("gives up after three tries, with one key", async () => {\n  const { attempt, keys } = answering(503);\n  expect((await charge(attempt, "order-1")).status).toBe(503);\n  expect(keys).toEqual(["order-1", "order-1", "order-1"]);\n});\n\ntest("never retries a decline", async () => {\n  const { attempt, keys } = answering(402);\n  await charge(attempt, "order-2");\n  expect(keys).toHaveLength(1);\n});\n',
        },
      },
      {
        tool: "write_file",
        args: {
          path: "migrations/0007_payment_attempts.sql",
          content:
            "ALTER TABLE payments ADD COLUMN attempts integer NOT NULL DEFAULT 1;\n",
        },
      },
      { tool: "run_command", args: { command: "bun test src/checkout" } },
      { tool: "run_command", args: { command: "git status --short" } },
      // Not routine dev work, so it waits for Sam's OK.
      { tool: "run_command", args: { command: "bun run db:migrate" } },
      { text: "Migrated. Committing next." },
    ],
  },
  {
    name: "search-typos",
    task: "Search should forgive typos\n\nA search for “sneakres” should still find sneakers.",
    plan: [
      { tool: "read_file", args: { path: "src/search/search.ts" } },
      { tool: "run_command", args: { command: "bun test src/search" } },
      { hold: true },
    ],
  },
  {
    name: "dark-mode-charts",
    task: "Dark mode for the sales charts\n\nThe admin charts stay white in dark mode.",
    plan: [{ hold: true }],
  },
] satisfies { name: string; task: string; plan: Reply[] }[];

const STOREFRONT_LIST = `Here's this week's list. Two at a time, please, and merge the low-risk ones yourself.

${STOREFRONT_TASKS.map(({ task }) => `- ${task.split("\n")[0]}`).join("\n")}`;

/** warehouse's open issues, as `gh issue list` prints them. */
const WAREHOUSE_ISSUES = [
  [212, "Stock goes negative after refunds"],
  [215, "Sort pick lists by aisle"],
  [218, "Scanner drops leading zeros"],
  [221, "Alert fires twice for low stock"],
  [224, "Reorder point per product"],
  [227, "Receiving page slow past 500 lines"],
  [230, "Labels cut off long addresses"],
  [233, "CSV import breaks on CRLF"],
  [236, "Show bin locations on pick lists"],
] as const;
const WAREHOUSE_LIST = WAREHOUSE_ISSUES.map(
  ([number, title]) => `#${number}\t${title}`
).join("\n");

/** Sam's own teammates, before any repo: planning, research and writing. */
async function hireTeam(stage: Stage) {
  const { app, page, script } = stage;
  await setClock(app, at(2, 8, 52));
  await onboard(page, stage.gateway.url);
  // The model by the name the gateway form suggests, not the mock's own.
  await call(page, "saveGateway", {
    preset: "custom",
    baseURL: stage.gateway.url,
    model: "gpt-5.4-mini",
    vision: false,
  });
  const { conversations } = await call(page, "bootstrap");
  const chiefOfStaff = conversations[0]?.id ?? "";
  script("plan launch week", [
    {
      text: "Here's a shape for it:\n\n- **Mornings** stay clear for reviews until noon\n- **Calls** go after 1 PM, back to back\n- **Each morning at 9** you get one note: what shipped and what's waiting on you\n\nWant me to set up that 9 AM note as a routine?",
    },
  ]);
  await say(
    page,
    chiefOfStaff,
    "Help me plan launch week. I want my mornings free for reviews."
  );
  await replied(page, chiefOfStaff, "Here's a shape for it");

  await setClock(app, at(1, 14, 5));
  const researcher = await call(page, "createBot", {
    name: "Researcher",
    role: "Digs into anything",
    instructions: "Dig into what Sam asks about and answer briefly.",
    mark: { color: "blue", shape: "circle", eyes: "wide" },
  });
  script("Which payment errors are safe to retry", [
    {
      text: "Retry the ones that mean *try again later*, never the ones that mean *no*.\n\n| Error | Retry? | Why |\n| --- | --- | --- |\n| Timeout, 502, 503 | Yes, with backoff | The charge may not have reached the bank |\n| 429 | Yes, after the wait it asks for | The processor is busy, not saying no |\n| Card declined | No | Asking again gets the same answer |\n| Insufficient funds | No | Ask the shopper for another card |\n\nSend the same idempotency key with every attempt, so a retry can never charge twice.",
    },
  ]);
  await say(
    page,
    researcher.conversation.id,
    "Which payment errors are safe to retry?"
  );
  await replied(page, researcher.conversation.id, "Retry the ones");
  const writer = await call(page, "createBot", {
    name: "Writer",
    role: "Drafts in your voice",
    instructions: "Write in Sam's voice: short, plain and friendly.",
    mark: { color: "purple", shape: "cloud", eyes: "happy" },
  });
  for (const id of [
    chiefOfStaff,
    researcher.conversation.id,
    writer.conversation.id,
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: pins keep the order they were pinned in.
    await call(page, "updateConversation", id, { pinned: true });
  }
  return { writer: writer.conversation.id };
}

/** storefront: the chief takes on the week's list, two task bots at a time. */
async function runStorefront(stage: Stage) {
  const { app, page, script } = stage;
  await setClock(app, at(1, 16, 12));
  const repo = makeRepo("storefront", {
    "README.md":
      "# storefront\n\nThe shop's web app: catalog, cart and checkout.\n\n```sh\nbun install\nbun test\n```\n",
    "package.json": packageJson("storefront", {
      test: "bun test",
      typecheck: "tsc --noEmit",
      "db:migrate": "bun scripts/migrate.ts",
    }),
    "src/pricing/coupons.ts":
      "export const applyCoupon = (cents: number, percent: number) =>\n  Math.floor(cents * (1 - percent / 100));\n",
    "src/orders/export.ts": "export const exportOrders = () => [];\n",
    "src/cart/cart.ts": "export const CART_DAYS = 7;\n",
    "src/cart/cart.test.ts":
      'import { expect, test } from "bun:test";\nimport { CART_DAYS } from "./cart";\n\ntest("carts keep items for a week", () => {\n  expect(CART_DAYS).toBe(7);\n});\n',
    "src/search/search.test.ts":
      'import { expect, test } from "bun:test";\nimport { search } from "./search";\n\ntest("finds items by name", () => {\n  expect(search(["sneakers", "socks"], "sneak")).toEqual(["sneakers"]);\n});\n',
    "src/search/search.ts":
      "export const search = (items: string[], query: string) =>\n  items.filter((item) => item.includes(query));\n",
    "src/checkout/charge.ts":
      "export async function charge(attempt: () => Promise<void>) {\n  for (;;) {\n    try {\n      return await attempt();\n    } catch {}\n  }\n}\n",
  });
  const { chat: chief, project: storefront } = await addProject(
    stage,
    repo,
    "Hi Sam! I read through storefront and saved notes for the task bots: Bun, TypeScript, a test for every fix. What should we take on first?"
  );
  stage.chief = chief;
  // Set in the chief's details when the repo was added.
  await call(page, "updateProject", storefront.id, {
    commandPolicy: "routine",
  });

  for (const { task, plan } of STOREFRONT_TASKS) {
    script(task.split("\n")[0] ?? "", plan);
  }
  script("Here's this week's list", [
    {
      tool: "set_project_policy",
      args: { merge: "approved", low_risk_only: true, max_task_bots: 2 },
    },
    {
      calls: STOREFRONT_TASKS.map(({ name, task }) => ({
        tool: "spawn_task_bot",
        args: { name, task },
      })),
    },
    {
      text: "On it: six task bots, two at a time, each on its own branch. I'll merge the low-risk fixes myself and save the rest for you.",
    },
  ]);
  script("Task bot coupon-rounding reported", [
    { tool: "review_task_bot", args: { name: "coupon-rounding" } },
    {
      tool: "approve_task_bot",
      args: {
        name: "coupon-rounding",
        risk: "low",
        reason: "A one-line fix with a test",
      },
    },
    { text: "coupon-rounding is in. Next up: cart-test-flake." },
  ]);
  script("Task bot csv-order-export reported", [
    { tool: "review_task_bot", args: { name: "csv-order-export" } },
    {
      tool: "approve_task_bot",
      args: {
        name: "csv-order-export",
        risk: "medium",
        reason: "It changes how orders are read",
      },
    },
    {
      text: "csv-order-export looks good, but it changes how orders are read, so the merge is yours.",
    },
  ]);
  script("Task bot cart-test-flake reported", [
    {
      text: "That one's a product call, so it waits for you. The rest keeps going.",
    },
  ]);
  await say(page, chief, STOREFRONT_LIST);
  // Merging on its own loosens the policy, which asks Sam first.
  await allow(page, chief);
  // Gone by the time the scene is dressed (see tidyUp), so its look is set now.
  await until(page, ({ bots }) =>
    bots.some(({ name }) => name === "coupon-rounding")
  );
  const { bots: team } = await call(page, "bootstrap");
  const coupon = team.find(({ name }) => name === "coupon-rounding");
  if (coupon) {
    await call(page, "updateBot", coupon.id, {
      mark: MARKS["coupon-rounding"] ?? coupon.mark,
    });
  }

  await until(page, ({ bots, projects, waiting }) => {
    const stages = Object.fromEntries(
      bots.flatMap(({ name, task }) => (task ? [[name, task.status]] : []))
    );
    return (
      stages["csv-order-export"] === "review" &&
      stages["cart-test-flake"] === "blocked" &&
      stages["search-typos"] === "working" &&
      !("coupon-rounding" in stages) &&
      Object.keys(waiting).length === 1 &&
      projects[0]?.queue?.length === 1
    );
  });
  await replied(page, chief, "The rest keeps going");

  script("what you'll keep an eye on", [
    {
      text: "Hi! I'll check storefront's dependencies every Monday at 9 and only speak up when something's out of date.",
    },
  ]);
  await setClock(app, at(1, 16, 40));
  const gardener = await call(
    page,
    "hireTeammate",
    storefront.id,
    "dependency-gardener"
  );
  if ("error" in gardener) {
    throw new Error(gardener.error);
  }
  await replied(page, gardener.conversationId, "I'll check storefront's");
}

/** Wednesday morning: the standup, a second repo, and a group chat. */
async function nextMorning(stage: Stage, { writer }: { writer: string }) {
  const { app, page, script } = stage;
  await setClock(app, at(1, 17, 38));
  script("changelog line for the coupon fix", [
    {
      text: "**Fixed:** Coupons now round to the nearest cent. A 15% coupon on a $12.50 order comes to $10.63, as it should.",
    },
  ]);
  await say(page, writer, "Write a changelog line for the coupon fix.");
  await replied(page, writer, "Coupons now round");

  // The app's regular sweep sends the standup that's due at 9.
  await setClock(app, at(0, 9, 0));
  await call(page, "checkMerges");
  await replied(page, stage.chief, "**Standup for storefront");

  await setClock(app, at(0, 9, 18));
  const repo = makeRepo("warehouse", {
    "README.md":
      "# warehouse\n\nStock, picking and receiving for the shop.\n\n```sh\nbun install\nbun test\n```\n",
    "package.json": packageJson("warehouse", {
      test: "bun test",
      typecheck: "tsc --noEmit",
    }),
  });
  const warehouse = await addProject(
    stage,
    repo,
    "Hi Sam! warehouse handles stock, picking and receiving. I saved notes for the task bots. What's first?"
  );
  for (const [, title] of WAREHOUSE_ISSUES) {
    script(title, [{ hold: true }]);
  }
  script("Work through these", [
    { tool: "queue_tasks", args: { list: WAREHOUSE_LIST } },
    {
      text: "Nine issues, four at a time. The rest wait their turn, and you'll get one digest when the batch is done.",
    },
  ]);
  await setClock(app, at(0, 9, 21));
  await say(page, warehouse.chat, `Work through these:\n\n${WAREHOUSE_LIST}`);
  await until(
    page,
    ({ projects }) =>
      projects.find(({ id }) => id === warehouse.project.id)?.queue?.length ===
      5
  );

  await setClock(app, at(0, 9, 26));
  const modder = await call(page, "createBot", {
    name: "Modder",
    role: "Makes mods",
    instructions: "Change the app with mods and themes when Sam asks.",
    mark: { color: "magenta", shape: "burst", eyes: "sparkle" },
  });
  script("standup as a panel", [
    {
      text: "Yes. I'll write it as a mod with a Markdown panel, and nothing of it runs until you've read the files and approved them.",
    },
  ]);
  await say(
    page,
    modder.conversation.id,
    "Can you show the standup as a panel in the chief's computer?"
  );
  await replied(page, modder.conversation.id, "I'll write it as a mod");

  await setClock(app, at(0, 9, 31));
  const { bots } = await call(page, "bootstrap");
  const crew = ["Chief of Staff", "Writer", "Researcher"].flatMap(
    (name) => bots.find((bot) => bot.name === name)?.id ?? []
  );
  const group = await call(page, "createGroup", crew, "Launch crew");
  script("short FAQ for support", [
    {
      text: "Here's a first pass:\n\n**Was I charged twice?** No. When the bank is slow we try again, but every try carries the same key, so you're only charged once.\n\n**Why didn't you retry my declined card?** A decline is the bank saying no, and asking again gets the same answer. Try another card instead.",
    },
  ]);
  await say(
    page,
    group.id,
    "@Writer can you turn Researcher's notes on payment retries into a short FAQ for support?"
  );
  await replied(page, group.id, "Here's a first pass");
}

/**
 * Marks for the bots the app named itself, which it gives fresh marks at
 * random: chiefs keep the app's drop, task bots get one each for the rest.
 */
const MARKS: Record<string, Mark> = {
  "storefront Chief": { color: "pink", shape: "drop", eyes: "dots" },
  "storefront Dependency Gardener": {
    color: "lime",
    shape: "flower",
    eyes: "happy",
  },
  "warehouse Chief": { color: "sky", shape: "drop", eyes: "glance" },
  "coupon-rounding": { color: "amber", shape: "star", eyes: "happy" },
  "csv-order-export": { color: "teal", shape: "capsule", eyes: "dots" },
  "cart-test-flake": { color: "red", shape: "triangle", eyes: "glance" },
  "checkout-retries": { color: "purple", shape: "hexagon", eyes: "wide" },
  "search-typos": { color: "green", shape: "bear", eyes: "dots" },
};
const TASK_MARKS: Mark[] = [
  { color: "navy", shape: "mochi", eyes: "dots" },
  { color: "orange", shape: "diamond" },
  { color: "slate", shape: "square", eyes: "wink" },
  { color: "plum", shape: "heart", eyes: "happy" },
];

/**
 * The last touches, as Sam would make them in each bot's details: the marks,
 * a name that fits its row, and the chats Sam has already read.
 */
async function tidyUp(stage: Stage) {
  const { page } = stage;
  const { bots, conversations } = await call(page, "bootstrap");
  const others = bots.filter((bot) => bot.task && !MARKS[bot.name]);
  await Promise.all([
    ...bots.map((bot) => {
      const mark =
        MARKS[bot.name] ??
        TASK_MARKS[others.indexOf(bot) % TASK_MARKS.length] ??
        bot.mark;
      return call(page, "updateBot", bot.id, {
        mark,
        ...(bot.name === "storefront Dependency Gardener"
          ? { name: "storefront Gardener" }
          : {}),
      });
    }),
    ...conversations
      .filter(({ name }) => name !== "Launch crew")
      .map(({ id }) => call(page, "updateConversation", id, { unread: false })),
  ]);
}

/** Builds the whole scene, then pins the window's clock to just after it. */
async function buildScene(): Promise<Stage> {
  const launched = await launchApp();
  const stage: Stage = {
    ...launched,
    script: (phrase, plan) => launched.gateway.script(phrase, plan),
    chief: "",
  };
  const { writer } = await hireTeam(stage);
  await runStorefront(stage);
  await nextMorning(stage, { writer });
  await tidyUp(stage);
  await stage.page.clock.setFixedTime(at(0, 9, 34));
  await stage.page.reload();
  await expect(stage.page.getByTestId("composer")).toBeVisible();
  // Opening at the newest chat read it; its reply is still new to Sam.
  const { conversations } = await call(stage.page, "bootstrap");
  const crew = conversations.find(({ name }) => name === "Launch crew");
  if (crew) {
    await call(stage.page, "updateConversation", crew.id, { unread: true });
  }
  return stage;
}

/** No hover, or focus ring left over from getting here, unless `focus` keeps it. */
async function calm(page: Page, { focus = false } = {}) {
  await page.mouse.move(1, 400);
  const focused = page.locator(":focus");
  if (!focus && (await focused.count()) > 0) {
    await focused.evaluate((element) => element.blur());
  }
  await page.waitForTimeout(400);
}

/** A PNG's width and height, from its header. */
const pngSize = (png: Buffer) => ({
  width: png.readUInt32BE(16),
  height: png.readUInt32BE(20),
});

/** Device pixels per point in the app's screenshots. */
const SCALE = 2;

/**
 * The window as macOS draws it around the app: rounded corners, an outline,
 * a soft shadow and the traffic lights where the app leaves room for them
 * (titleBarStyle hiddenInset, trafficLightPosition 18, 18), in device pixels.
 */
function frameHtml(width: number, height: number, theme: Theme) {
  const pad = 40 * SCALE;
  const outline = theme === "light" ? "rgb(0 0 0 / 0.14)" : "rgb(0 0 0 / 0.7)";
  // Dark windows also get a faint light edge just inside, as macOS draws them.
  const edge = theme === "light" ? "transparent" : "rgb(255 255 255 / 0.16)";
  const shadow =
    theme === "light"
      ? `0 ${12 * SCALE}px ${32 * SCALE}px rgb(0 0 0 / 0.18), 0 ${2 * SCALE}px ${8 * SCALE}px rgb(0 0 0 / 0.08)`
      : `0 ${12 * SCALE}px ${36 * SCALE}px rgb(0 0 0 / 0.55)`;
  const lights = [
    ["#ff5f57", "#e0443e"],
    ["#febc2e", "#dea123"],
    ["#28c840", "#1aab29"],
  ]
    .map(
      ([fill, rim], i) =>
        `<i style="left:${(19 + i * 20) * SCALE}px;background:${fill};box-shadow:inset 0 0 0 ${SCALE / 2}px ${rim}"></i>`
    )
    .join("");
  return `<!doctype html><html><body style="margin:0;background:transparent">
<style>i{position:absolute;top:${20 * SCALE}px;width:${12 * SCALE}px;height:${12 * SCALE}px;border-radius:50%}</style>
<div style="position:relative;margin:${pad}px;width:${width}px;height:${height}px;border-radius:${12 * SCALE}px;overflow:hidden;box-shadow:0 0 0 1px ${outline},${shadow}">
<img src="shot.png" style="display:block;width:${width}px;height:${height}px">
<b style="position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px ${edge}"></b>${lights}
</div></body></html>`;
}

/** Frames a screenshot like a Mac window, offscreen in the app's own Electron. */
async function frame(app: ElectronApplication, shot: Buffer, theme: Theme) {
  const dir = mkdtempSync(join(tmpdir(), "ngb-frame-"));
  try {
    const { width, height } = pngSize(shot);
    writeFileSync(join(dir, "shot.png"), shot);
    writeFileSync(join(dir, "frame.html"), frameHtml(width, height, theme));
    const pad = 2 * 40 * SCALE;
    const png = await app.evaluate(
      async ({ BrowserWindow }, page) => {
        const window = new BrowserWindow({
          width: page.width,
          height: page.height,
          show: false,
          frame: false,
          transparent: true,
          backgroundColor: "#00000000",
          // Its own session: the app's lets the window load only the app's files.
          webPreferences: { offscreen: true, partition: "screenshot-frame" },
        });
        await window.loadFile(page.file);
        // Let the image decode and the shadow paint before the capture.
        await new Promise((resolve) => setTimeout(resolve, 300));
        const image = await window.webContents.capturePage();
        window.destroy();
        return image.toPNG().toString("base64");
      },
      {
        file: join(dir, "frame.html"),
        width: width + pad,
        height: height + pad,
      }
    );
    return Buffer.from(png, "base64");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How close to the timeline's top a cut line can end before it reads as a smudge. */
const SLIVER_PX = 12;

type Size = { width: number; height: number };

/** Resizes the app window to what `size` gives (leaving the rest), and says what it was. */
const resizeWindow = (app: ElectronApplication, size: Partial<Size> = {}) =>
  app.evaluate(({ BrowserWindow }, to): Size => {
    // The bots' screens are windows too; the app's own shows its renderer.
    const window = BrowserWindow.getAllWindows().find((each) =>
      each.webContents.getURL().endsWith("renderer/index.html")
    );
    const [width = 0, height = 0] = window?.getSize() ?? [];
    window?.setSize(to.width ?? width, to.height ?? height);
    return { width, height };
  }, size);

/**
 * When the chat sits at its newest message and the line at its top edge
 * only just peeks in, shortens the window by those few points so the cut
 * falls between lines. Returns what puts the window back.
 */
async function trimSliver(stage: Stage) {
  const { app, page } = stage;
  const before = await resizeWindow(app);
  const timeline = page.getByTestId("timeline");
  if ((await timeline.count()) === 0) {
    return () => resizeWindow(app, before);
  }
  for (let tries = 0; tries < 3; tries++) {
    // biome-ignore lint/performance/noAwaitInLoops: each try measures what the last one left.
    const sliver = await timeline.evaluate((element, most) => {
      if (element.scrollTop + element.clientHeight < element.scrollHeight - 1) {
        return 0;
      }
      const edge = element.getBoundingClientRect().top;
      const cut = [...element.querySelectorAll("*")].map((child) => {
        const { top, bottom } = child.getBoundingClientRect();
        return top < edge && bottom > edge && bottom - edge < most
          ? bottom - edge
          : 0;
      });
      return Math.ceil(Math.max(0, ...cut));
    }, SLIVER_PX);
    if (sliver === 0) {
      break;
    }
    const { height } = await resizeWindow(app);
    await resizeWindow(app, { height: height - sliver - 2 });
    await timeline.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  }
  return () => resizeWindow(app, before);
}

/** Saves what's on screen as `<name>-light.png` and `<name>-dark.png`. */
async function snap(stage: Stage, name: string, { focus = false } = {}) {
  const { app, page } = stage;
  mkdirSync(ASSETS, { recursive: true });
  const restore = await trimSliver(stage);
  for (const theme of THEMES) {
    // What Appearance → System would follow; Playwright otherwise holds the window on light.
    // biome-ignore lint/performance/noAwaitInLoops: one theme on screen at a time.
    await page.emulateMedia({ colorScheme: theme });
    await calm(page, { focus });
    const shot = await page.screenshot();
    writeFileSync(
      join(ASSETS, `${name}-${theme}.png`),
      await frame(app, shot, theme)
    );
  }
  await page.emulateMedia({ colorScheme: null });
  await restore();
}

/** Opens a chat from the sidebar, as a click would. */
async function open(page: Page, name: string) {
  await row(page, name).click();
  await expect(page.getByTestId("composer")).toHaveAttribute(
    "placeholder",
    `Ask ${name}`
  );
}

/**
 * Opens a task bot's chat from its project's folded summary, then folds it
 * again: unfolded, the sidebar outgrows the window.
 */
async function openTask(page: Page, name: string) {
  const summary = page.getByTestId("task-summary").first();
  await summary.click();
  await open(page, name);
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
}

/** The hero: the storefront chief's morning standup, with the team in the sidebar. */
async function hero(stage: Stage) {
  await open(stage.page, "storefront Chief");
  await snap(stage, "hero");
}

/** A project from the start: Sam's list, the chief's plan, and how it runs. */
async function project(stage: Stage) {
  const { page } = stage;
  await open(page, "storefront Chief");
  await page.getByRole("button", { name: "Details" }).click();
  // Past the repo's folder, which is somewhere temporary.
  await page
    .getByText("How it runs")
    .evaluate((title) => title.scrollIntoView({ block: "start" }));
  await page
    .getByTestId("timeline")
    .evaluate((timeline) => timeline.scrollTo({ top: 0 }));
  await snap(stage, "project");
  await page.getByRole("button", { name: "Details" }).click();
}

/** Safe by default: tests and git ran on their own, the migration waits for Sam. */
async function approval(stage: Stage) {
  const { app, page } = stage;
  await openTask(page, "checkout-retries");
  // A little wider than the app opens, so the approval's buttons fit on a row beside the terminal.
  const before = await resizeWindow(app, { width: 1440 });
  await page.getByRole("button", { name: "Computer view" }).click();
  const computer = page.getByTestId("computer");
  await computer.getByRole("button", { name: "Terminal" }).click();
  await snap(stage, "approval");
  await computer.getByRole("button", { name: "Close" }).click();
  await resizeWindow(app, before);
}

/** Keyboard first: ⌘K over the researcher's answer, with what needs Sam on top. */
async function switcher(stage: Stage) {
  const { app, page } = stage;
  await page
    .getByTestId("pins")
    .getByRole("button", { name: "Researcher" })
    .click();
  await pickMenu(app, "View", "Go To…");
  await expect(page.getByTestId("switcher")).toBeVisible();
  await snap(stage, "switcher", { focus: true });
  await page.keyboard.press("Escape");
}

test.describe.configure({ mode: "serial" });

let built: Stage | undefined;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  built = await buildScene();
});

test.afterAll(async () => {
  await built?.close();
  for (const folder of repos) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A test that runs one scene on the scene built before them all. */
const scene = (run: (stage: Stage) => Promise<void>) => async () => {
  if (!built) {
    throw new Error("The scene wasn't built");
  }
  await run(built);
};

test("hero", scene(hero));
test("project", scene(project));
test("approval", scene(approval));
test("switcher", scene(switcher));

// ---------------------------------------------------------------------------
// Scenes for the docs site (docs/), each one a picture a docs page shows with
// <Screenshot name="…">. Kept together here so the README's scenes above stay
// the README's.
// ---------------------------------------------------------------------------

/** Where bots think: Settings → Models, with the plans that take over and today's usage. */
async function settingsModels(stage: Stage) {
  const { app, page } = stage;
  await page
    .getByTestId("pins")
    .getByRole("button", { name: "Researcher" })
    .click();
  await pickMenu(app, "Not Grok Bot", "Settings…");
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: "Models", exact: true }).click();
  // Today's usage comes in after the page opens and makes it longer; scrolled
  // before then, the page stops short.
  await expect(
    settings.getByText("Counted on this Mac. Nothing leaves it.")
  ).toBeVisible();
  // Past the gateway form, whose address is the test's own server.
  await settings
    .getByText("When a plan runs out")
    .evaluate((title) => title.scrollIntoView({ block: "start" }));
  await snap(stage, "settings-models");
  await settings.getByRole("button", { name: "Close settings" }).click();
}

/** Chats: the researcher's answer, as a chat reads. */
async function chat(stage: Stage) {
  await stage.page
    .getByTestId("pins")
    .getByRole("button", { name: "Researcher" })
    .click();
  await snap(stage, "chat");
}

/** A bot's details, with the look picker open on its colors. */
async function details(stage: Stage) {
  const { page } = stage;
  await page
    .getByTestId("pins")
    .getByRole("button", { name: "Researcher" })
    .click();
  await page.getByRole("button", { name: "Details" }).click();
  await page.getByText("Change look").click();
  await expect(page.getByTestId("look-picker")).toBeVisible();
  await snap(stage, "details");
  await page.getByRole("button", { name: "Details" }).click();
}

/** Bot packs: what sharing the researcher would carry. */
async function shareBot(stage: Stage) {
  const { page } = stage;
  await page
    .getByTestId("pins")
    .getByRole("button", { name: "Researcher" })
    .click();
  await page.getByRole("button", { name: "Details" }).click();
  await page.getByText("Share bot…").click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("In the pack")).toBeVisible();
  await snap(stage, "share-bot");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Details" }).click();
}

test("settings-models", scene(settingsModels));
test("chat", scene(chat));
test("details", scene(details));
test("share-bot", scene(shareBot));
