import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, ElectronApplication, Page } from "@playwright/test";
import { test } from "@playwright/test";
import { installProbe } from "./bench-probe";
import type { BenchProfile } from "./bench-profile";
import { SEEDED_AT, seedProfile } from "./bench-profile";
import { launchApp, onboard } from "./helpers";
import { LONG_REPLY } from "./mock-gateway";
import { scratchRepo } from "./project-helpers";

// How the app feels with a big team: launch, switching chats, a 2,000-message
// chat, typing, several bots streaming at once, Settings and details. Run with
// `bun run bench`. BENCH_LABEL names the results file in bench-results/,
// BENCH_STREAMERS says how many bots stream at once (6), BENCH_LAUNCHES how
// many fresh launches to time (3),
// BENCH_SHOTS=1 also saves the main screens in light and dark, and
// BENCH_TRACE=1 or BENCH_PROFILE=1 add where the main thread's time went.

/** Fresh launches to time (BENCH_LAUNCHES). */
const LAUNCHES = Number(process.env.BENCH_LAUNCHES ?? 3);
const SWITCHES = 12;
const OPENS = 4;
const TYPED = "Can you look at the failing build on main and fix it";
const STREAMED_WORDS = LONG_REPLY.split(/(?<= )/u).length;
/** How many bots stream at once (BENCH_STREAMERS). */
const STREAMERS = Number(process.env.BENCH_STREAMERS ?? 6);
const label = process.env.BENCH_LABEL ?? "latest";
const resultsDir = join(import.meta.dirname, "..", "bench-results");

type Stats = { n: number; median: number; p95: number; max: number };

function stats(values: number[]): Stats {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    n: sorted.length,
    median: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted.at(-1) ?? 0),
  };
}

/** Runs `measure` `count` times, one after another, since measurements mustn't overlap. */
async function repeat<T>(count: number, measure: (run: number) => Promise<T>) {
  const results: T[] = [];
  for (let run = 0; run < count; run++) {
    // biome-ignore lint/performance/noAwaitInLoops: one measurement at a time.
    results.push(await measure(run));
  }
  return results;
}

const settle = (page: Page, ms = 300) => page.waitForTimeout(ms);

type Metrics = Partial<Record<string, number>>;

async function cdpMetrics(cdp: CDPSession): Promise<Metrics> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
}

/** Main-thread work between two metric snapshots: durations in milliseconds, counts as they are. */
function workBetween(before: Metrics, after: Metrics) {
  const delta = (name: string) => (after[name] ?? 0) - (before[name] ?? 0);
  const ms = (name: string) => Math.round(delta(name) * 1000);
  return {
    scriptMs: ms("ScriptDuration"),
    layoutMs: ms("LayoutDuration"),
    styleMs: ms("RecalcStyleDuration"),
    taskMs: ms("TaskDuration"),
    layouts: delta("LayoutCount"),
    styleRecalcs: delta("RecalcStyleCount"),
  };
}

/** A JavaScript CPU profile until the returned function is called: self time by function. */
async function startProfile(cdp: CDPSession) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  return async () => {
    const { profile } = await cdp.send("Profiler.stop");
    const byNode = new Map(profile.nodes.map((node) => [node.id, node]));
    const self: Record<string, number> = {};
    for (const [i, id] of (profile.samples ?? []).entries()) {
      const frame = byNode.get(id)?.callFrame;
      const where = frame
        ? `${frame.functionName || "(anonymous)"} ${frame.url.split("/").at(-1)}:${frame.lineNumber}`
        : "?";
      self[where] = (self[where] ?? 0) + (profile.timeDeltas?.[i] ?? 0) / 1000;
    }
    return Object.entries(self)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 25)
      .map(([name, ms]) => `${Math.round(ms)}ms ${name}`);
  };
}

/** The same for the main process, through its own inspector. */
async function startMainProfile(app: ElectronApplication) {
  type Node = {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
  };
  type Profile = { nodes: Node[]; samples?: number[]; timeDeltas?: number[] };
  await app.evaluate(() => {
    const { Session } = process.getBuiltinModule("node:inspector");
    const session = new Session();
    session.connect();
    session.post("Profiler.enable");
    session.post("Profiler.setSamplingInterval", { interval: 200 });
    session.post("Profiler.start");
    Object.assign(globalThis, { __benchProfiler: session });
  });
  return async () => {
    const profile: Profile = await app.evaluate(
      () =>
        new Promise((done) => {
          const { __benchProfiler: session } = globalThis as unknown as {
            __benchProfiler: import("node:inspector").Session;
          };
          session.post("Profiler.stop", (_error, result) => {
            session.disconnect();
            done(result.profile);
          });
        })
    );
    const byNode = new Map(profile.nodes.map((node) => [node.id, node]));
    const self: Record<string, number> = {};
    for (const [i, id] of (profile.samples ?? []).entries()) {
      const frame = byNode.get(id)?.callFrame;
      const where = frame
        ? `${frame.functionName || "(anonymous)"} ${frame.url.split("/").slice(-2).join("/")}:${frame.lineNumber}`
        : "?";
      self[where] = (self[where] ?? 0) + (profile.timeDeltas?.[i] ?? 0) / 1000;
    }
    return Object.entries(self)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 25)
      .map(([name, ms]) => `${Math.round(ms)}ms ${name}`);
  };
}

/** A trace until the returned function is called: the renderer main thread's time by kind of work. */
async function startTrace(cdp: CDPSession) {
  type TraceEvent = {
    name: string;
    ph: string;
    dur?: number;
    tid: number;
    pid: number;
    args?: { name?: string };
  };
  const events: TraceEvent[] = [];
  cdp.on("Tracing.dataCollected", ({ value }) => {
    // The protocol types say strings; trace events are objects.
    events.push(...(value as unknown as TraceEvent[]));
  });
  await cdp.send("Tracing.start", {
    categories:
      "devtools.timeline,disabled-by-default-devtools.timeline,v8.execute",
    transferMode: "ReportEvents",
  });
  return async () => {
    const complete = new Promise((done) =>
      cdp.once("Tracing.tracingComplete", done)
    );
    await cdp.send("Tracing.end");
    await complete;
    const main = events.find(
      (event) =>
        event.name === "thread_name" && event.args?.name === "CrRendererMain"
    );
    const totals: Record<string, number> = {};
    for (const event of events) {
      if (
        event.ph === "X" &&
        event.tid === main?.tid &&
        event.pid === main.pid
      ) {
        totals[event.name] =
          (totals[event.name] ?? 0) + (event.dur ?? 0) / 1000;
      }
    }
    return Object.fromEntries(
      Object.entries(totals)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 16)
        .map(([name, ms]) => [name, Math.round(ms)])
    );
  };
}

/** Every frame's time since the one before, while `on`. */
type FrameMeter = { frames: number[]; on: boolean; start: number };

/** Frame times, long tasks and frames, React commits and main-thread work while `run` goes. */
/** The app being measured: its main process, its window, and a DevTools session on the window. */
type Bench = { app: ElectronApplication; page: Page; cdp: CDPSession };

/** CPU time each kind of process has used so far, in milliseconds. */
async function cpuTime(app: ElectronApplication) {
  const processes = await app.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .map(({ type, cpu }) => ({ type, seconds: cpu.cumulativeCPUUsage ?? 0 }))
  );
  const total = (type: string) =>
    Math.round(
      processes
        .filter((process) => process.type === type)
        .reduce((sum, { seconds }) => sum + seconds * 1000, 0)
    );
  return { main: total("Browser"), window: total("Tab"), gpu: total("GPU") };
}

async function underLoad<T>({ app, page, cdp }: Bench, run: () => Promise<T>) {
  const from = await page.evaluate(() => {
    const meter: FrameMeter = {
      frames: [],
      on: true,
      start: performance.now(),
    };
    const tick = (now: number, last: number) => {
      meter.frames.push(now - last);
      if (meter.on) {
        requestAnimationFrame((next) => tick(next, now));
      }
    };
    requestAnimationFrame((now) =>
      requestAnimationFrame((next) => tick(next, now))
    );
    Object.assign(window, { __meter: meter });
    window.__bench.flush();
    return {
      commits: window.__bench.commits,
      longTasks: window.__bench.longTasks.length,
      longFrames: window.__bench.longFrames.length,
    };
  });
  const before = await cdpMetrics(cdp);
  const cpuBefore = await cpuTime(app);
  const tracing = process.env.BENCH_TRACE ? await startTrace(cdp) : null;
  const profiling = process.env.BENCH_PROFILE ? await startProfile(cdp) : null;
  const profilingMain = process.env.BENCH_PROFILE
    ? await startMainProfile(app)
    : null;
  const result = await run();
  const after = await cdpMetrics(cdp);
  const cpuAfter = await cpuTime(app);
  const measured = await page.evaluate((start) => {
    window.__bench.flush();
    const { __meter: meter } = window as unknown as { __meter: FrameMeter };
    meter.on = false;
    return {
      elapsedMs: Math.round(performance.now() - meter.start),
      frames: meter.frames,
      commits: window.__bench.commits - start.commits,
      longTasks: window.__bench.longTasks
        .slice(start.longTasks)
        .map(({ duration }) => duration),
      longFrames: window.__bench.longFrames.slice(start.longFrames),
    };
  }, from);
  return {
    result,
    elapsedMs: measured.elapsedMs,
    fps: Math.round((measured.frames.length / measured.elapsedMs) * 1000),
    frameMs: stats(measured.frames),
    framesOver50ms: measured.frames.filter((ms) => ms > 50).length,
    commits: measured.commits,
    longTasks: {
      count: measured.longTasks.length,
      totalMs: Math.round(measured.longTasks.reduce((a, b) => a + b, 0)),
      maxMs: Math.round(Math.max(0, ...measured.longTasks)),
    },
    longFrames: measured.longFrames.slice(0, 8),
    work: workBetween(before, after),
    /** CPU time used meanwhile by the main process, the window and the GPU process. */
    cpuMs: {
      main: cpuAfter.main - cpuBefore.main,
      window: cpuAfter.window - cpuBefore.window,
      gpu: cpuAfter.gpu - cpuBefore.gpu,
    },
    ...(tracing ? { trace: await tracing() } : {}),
    ...(profiling ? { profile: await profiling() } : {}),
    ...(profilingMain ? { mainProfile: await profilingMain() } : {}),
  };
}

/** Clicks `selector` and times it until `until` is on screen and the frame after it has painted. */
function timeClick(page: Page, selector: string, until: string) {
  return page.evaluate(
    async ({ target, shown }) => {
      const started = performance.now();
      document.querySelector<HTMLElement>(target)?.click();
      while (!document.querySelector(shown)) {
        // biome-ignore lint/performance/noAwaitInLoops: waits frame by frame.
        await new Promise((done) => requestAnimationFrame(done));
      }
      await new Promise((done) =>
        requestAnimationFrame(() => setTimeout(done))
      );
      return performance.now() - started;
    },
    { target: selector, shown: until }
  );
}

/** Opens a chat from the sidebar, timed until its last message has painted. */
const switchTo = (page: Page, chat: { id: string; lastItemId: string }) =>
  timeClick(
    page,
    `[data-conversation="${chat.id}"]`,
    `[data-item-id="${chat.lastItemId}"]`
  );

/** Waits for the open long chat and the sidebar's rows; returns when (epoch ms). */
async function usable(page: Page, profile: BenchProfile) {
  await page.waitForFunction(
    (id) =>
      document.querySelector(`[data-item-id="${id}"]`) !== null &&
      document.querySelectorAll("[data-conversation]").length > 40,
    profile.longChats[0]?.lastItemId ?? "",
    { polling: "raf", timeout: 60_000 }
  );
  return page.evaluate(() => performance.timeOrigin + performance.now());
}

async function memory(app: ElectronApplication, cdp: CDPSession) {
  const metrics = await cdpMetrics(cdp);
  const processes = await app.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .map(({ type, memory: { workingSetSize } }) => ({ type, workingSetSize }))
  );
  const mb = (kb: number) => Math.round(kb / 1024);
  const sum = (list: typeof processes) =>
    list.reduce((total, { workingSetSize }) => total + workingSetSize, 0);
  return {
    jsHeapMb: Math.round((metrics.JSHeapUsedSize ?? 0) / 1_048_576),
    domNodes: metrics.Nodes ?? 0,
    rendererMb: mb(sum(processes.filter(({ type }) => type === "Tab"))),
    allProcessesMb: mb(sum(processes)),
  };
}

/** Asks every streamer for the long reply; resolves with the item events once they've all finished. */
function streamAll(page: Page, profile: BenchProfile) {
  return page.evaluate(
    async (ids) => {
      let events = 0;
      const off = window.ngb.on("items", () => {
        events++;
      });
      const finished = new Promise<void>((done) => {
        const stop = window.ngb.on("snapshot", (patch) => {
          const { working } = patch as { working?: Record<string, string[]> };
          if (working && Object.keys(working).length === 0) {
            stop();
            done();
          }
        });
      });
      await Promise.all(
        ids.map((id) =>
          window.ngb.invoke("send", id, {
            text: "Stream a long reply",
            attachments: [],
          })
        )
      );
      await finished;
      off();
      return events;
    },
    profile.streamers.slice(0, STREAMERS)
  );
}

/** Launch to the first usable frame, on a fresh process each time. */
async function measureLaunches(
  launched: Awaited<ReturnType<typeof launchApp>>,
  seed: () => BenchProfile
) {
  let profile: BenchProfile | undefined;
  let session = await launched.restart({
    whileClosed: () => {
      profile = seed();
    },
  });
  if (!profile) {
    throw new Error("The profile wasn't seeded");
  }
  const seeded = profile;
  const runs = await repeat(LAUNCHES, async (run) => {
    if (run > 0) {
      session = await launched.restart();
    }
    const readyAt = await usable(session.page, seeded);
    const mainStart = await session.app.evaluate(
      () => Date.now() - process.uptime() * 1000
    );
    const fromNavigation = await session.page.evaluate(
      (at) => at - performance.timeOrigin,
      readyAt
    );
    await settle(session.page, 1500);
    return { fromProcess: readyAt - mainStart, fromNavigation };
  });
  return {
    session,
    profile: seeded,
    launch: {
      processStartToUsableMs: stats(runs.map((run) => run.fromProcess)),
      navigationToUsableMs: stats(runs.map((run) => run.fromNavigation)),
    },
  };
}

/** Hopping between chats: first visits load their messages, revisits don't; then the long chats. */
async function measureSwitching(bench: Bench, profile: BenchProfile) {
  const { page } = bench;
  const hops = profile.chats.slice(0, SWITCHES);
  const visit = () =>
    repeat(hops.length, async (i) => {
      const ms = await switchTo(page, hops[i] ?? { id: "", lastItemId: "" });
      await settle(page, 150);
      return ms;
    });
  const firstVisits = await visit();
  const revisiting = await underLoad(bench, visit);
  const revisits = revisiting.result;
  const [atlas, nova] = profile.longChats;
  const [small] = hops;
  if (!(atlas && nova && small)) {
    throw new Error("The profile has no long chats");
  }
  const longFirstVisit = await switchTo(page, nova);
  await settle(page);
  const hopping = await underLoad(bench, () =>
    repeat(OPENS, async () => {
      const away = await switchTo(page, small);
      await settle(page);
      const back = await switchTo(page, atlas);
      await settle(page);
      return { away, back };
    })
  );
  return {
    smallChatFirstVisitMs: stats(firstVisits),
    smallChatRevisitMs: stats(revisits),
    longChatFirstVisitMs: Math.round(longFirstVisit),
    longChatRevisitMs: stats(hopping.result.map(({ back }) => back)),
    awayFromLongChatMs: stats(hopping.result.map(({ away }) => away)),
    smallChatRevisits: { ...revisiting, result: undefined, frameMs: undefined },
    longChatHops: { ...hopping, result: undefined, frameMs: undefined },
  };
}

/** Types into the composer, then clears it; returns each key's time to the next frame. */
async function typeAndClear(page: Page, delay: number) {
  const composer = page.getByTestId("composer");
  await composer.click();
  await page.evaluate(() => {
    window.__bench.keys = [];
  });
  await page.keyboard.type(TYPED, { delay });
  await settle(page, 200);
  const keys = await page.evaluate(() => window.__bench.keys);
  await composer.fill("");
  return keys;
}

/** Six bots streaming at once while the long chat is open, typing meanwhile; then again counting renders. */
async function measureStreaming(bench: Bench, profile: BenchProfile) {
  const { page } = bench;
  const timed = await underLoad(bench, async () => {
    const done = streamAll(page, profile);
    await settle(page, 1500);
    const keys = await typeAndClear(page, 60);
    return { events: await done, keys };
  });
  await settle(page, 1000);
  // Counting what each commit rendered slows it, so it's timed apart.
  await page.evaluate(() => window.__bench.count(true));
  const counted = await underLoad(bench, () => streamAll(page, profile));
  const renders = await page.evaluate(() => {
    const tally = {
      total: window.__bench.renders,
      byName: window.__bench.byName,
    };
    window.__bench.count(false);
    return tally;
  });
  await settle(page, 1000);
  const tokens = STREAMED_WORDS * STREAMERS;
  return {
    streaming: {
      ...timed,
      result: undefined,
      itemEvents: timed.result.events,
      typingKeyToFrameMs: stats(timed.result.keys),
      commitsPerToken: Math.round((timed.commits / tokens) * 100) / 100,
    },
    streamingRenders: {
      commits: counted.commits,
      componentRenders: renders.total,
      rendersPerCommit: Math.round(
        renders.total / Math.max(1, counted.commits)
      ),
      top: Object.entries(renders.byName)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 15),
    },
  };
}

/** Opening the details panel and Settings over the long chat. */
async function measurePanels(bench: Bench) {
  const { page } = bench;
  const panels = await underLoad(bench, () =>
    repeat(OPENS, async () => {
      const details = await timeClick(
        page,
        '[aria-label="Details"]',
        '[data-testid="details"]'
      );
      await settle(page);
      await page.getByRole("button", { name: "Details" }).click();
      await settle(page);
      const settings = await timeClick(
        page,
        'footer [aria-label="Settings"]',
        '[role="dialog"]'
      );
      await settle(page);
      await page.keyboard.press("Escape");
      await settle(page);
      return { details, settings };
    })
  );
  return {
    openDetailsMs: stats(panels.result.map(({ details }) => details)),
    openSettingsMs: stats(panels.result.map(({ settings }) => settings)),
    panels: { ...panels, result: undefined, frameMs: undefined },
  };
}

/**
 * The main screens in light and dark, for comparing before and after a
 * change: on the profile as seeded, with the window's clock a minute after
 * it was, so times read the same on every run.
 */
async function screenshots(page: Page, profile: BenchProfile) {
  const dir = join(resultsDir, `shots-${label}`);
  mkdirSync(dir, { recursive: true });
  await page.clock.setFixedTime(SEEDED_AT + 60_000);
  await page.reload();
  await usable(page, profile);
  const [atlas] = profile.longChats;
  if (!atlas) {
    return;
  }
  const shot = async (name: string) => {
    // No hover or focus ring left over from the clicks that got here.
    await page.mouse.move(700, 30);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await settle(page, 200);
    await page.screenshot({ path: join(dir, `${name}.png`) });
    // Where each message on screen sits, to tell a layout change from a raster one.
    const layout = await page.evaluate(() => {
      const timeline = document.querySelector('[data-testid="timeline"]');
      const box = timeline?.getBoundingClientRect();
      return {
        scrollTop: timeline?.scrollTop,
        messages: [...document.querySelectorAll("[data-item-id]")].flatMap(
          (element) => {
            const rect = element.getBoundingClientRect();
            return box && rect.bottom > box.top && rect.top < box.bottom
              ? [
                  [
                    element.getAttribute("data-item-id"),
                    rect.top - box.top,
                    rect.left,
                    rect.width,
                    rect.height,
                  ],
                ]
              : [];
          }
        ),
      };
    });
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(layout));
  };
  await repeat(2, async (run) => {
    const theme = run === 0 ? "light" : "dark";
    await page.emulateMedia({ colorScheme: theme });
    await switchTo(page, atlas);
    await settle(page, 800);
    await shot(`${theme}-long-chat`);
    // Up the history to a bubble 300 messages back, however much of it is drawn so far.
    await page.evaluate(async (id) => {
      const timeline = document.querySelector('[data-testid="timeline"]');
      while (timeline && !document.querySelector(`[data-item-id="${id}"]`)) {
        timeline.scrollTop = 0;
        // biome-ignore lint/performance/noAwaitInLoops: waits frame by frame.
        await new Promise((done) => requestAnimationFrame(done));
      }
      document
        .querySelector(`[data-item-id="${id}"]`)
        ?.scrollIntoView({ block: "center" });
    }, atlas.olderItemId);
    await settle(page, 500);
    await shot(`${theme}-long-chat-older`);
    await page.getByTestId("timeline").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.getByTestId("task-summary").first().click();
    await settle(page);
    await shot(`${theme}-tasks-open`);
    await page.getByTestId("task-summary").first().click();
    await page.getByRole("button", { name: "Details" }).click();
    await settle(page, 600);
    await shot(`${theme}-details`);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await settle(page, 600);
    await shot(`${theme}-settings`);
    await page.keyboard.press("Escape");
    await settle(page);
  });
  await page.emulateMedia({ colorScheme: null });
}

test("the UI stays fast with a big team", async () => {
  test.setTimeout(15 * 60_000);
  const repos = Array.from({ length: 8 }, () => scratchRepo().repo);
  // In sRGB whatever display the window lands on, so screenshots compare across runs.
  const launched = await launchApp({ args: ["--force-color-profile=srgb"] });
  const results: Record<string, unknown> = { label };
  try {
    await onboard(launched.page, launched.gateway.url);
    const { session, profile, launch } = await measureLaunches(launched, () =>
      seedProfile(join(launched.dataDir, "not-grok-bot.db"), repos)
    );
    results.launch = launch;
    let { app, page } = session;
    if (process.env.BENCH_SHOTS) {
      await screenshots(page, profile);
      // The screenshots' clock stays with their window, so measure on a fresh one.
      ({ app, page } = await launched.restart());
      await usable(page, profile);
    }

    // From here on with the probe, which has to be in before React loads.
    await app.context().addInitScript(installProbe);
    await page.reload();
    await usable(page, profile);
    await settle(page, 1500);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const bench: Bench = { app, page, cdp };
    results.memoryAtLaunch = await memory(app, cdp);
    results.idle = await underLoad(bench, () => settle(page, 2000));
    results.switching = await measureSwitching(bench, profile);

    // Scrolling the long chat from the bottom up, as a trackpad would.
    const box = await page.getByTestId("timeline").boundingBox();
    if (!box) {
      throw new Error("No timeline");
    }
    results.scrollLongChat = await underLoad(bench, () =>
      cdp.send("Input.synthesizeScrollGesture", {
        x: Math.round(box.x + box.width / 2),
        y: Math.round(box.y + box.height / 2),
        yDistance: 20_000,
        speed: 4000,
        gestureSourceType: "mouse",
      })
    );
    await page.getByTestId("timeline").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await settle(page);

    const typing = await underLoad(bench, () => typeAndClear(page, 40));
    results.typing = {
      keyToFrameMs: stats(typing.result),
      commitsPerKey: Math.round((typing.commits / TYPED.length) * 10) / 10,
      longTasks: typing.longTasks,
      work: typing.work,
    };

    Object.assign(results, await measureStreaming(bench, profile));
    Object.assign(results, await measurePanels(bench));
    results.memoryAtEnd = await memory(app, cdp);
  } finally {
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(
      join(resultsDir, `${label}.json`),
      `${JSON.stringify(results, null, 2)}\n`
    );
    console.log(JSON.stringify(results, null, 2));
    await launched.close();
    for (const repo of repos) {
      rmSync(repo, { recursive: true, force: true });
    }
  }
});
