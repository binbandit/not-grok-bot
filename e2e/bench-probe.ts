// What the UI benchmark (ui.bench.ts) installs in the window before React
// loads: a stand-in for React DevTools' hook that counts commits and, while
// asked to, the components each commit rendered; long tasks; and the latency
// from each key press to the next frame. Read back as `window.__bench`.

export type BenchState = {
  commits: number;
  /** Component renders counted since `count(true)`, in all and by name. */
  renders: number;
  byName: Record<string, number>;
  /** Starts counting renders from what's on screen now, or stops. */
  count: (on: boolean) => void;
  longTasks: { start: number; duration: number }[];
  /** Frames that took over 50 ms to produce, and what ran in them. */
  longFrames: { duration: number; blocking: number; scripts: string[] }[];
  /** Hands over entries the observers haven't delivered yet. */
  flush: () => void;
  /** Milliseconds from each keydown to the frame after it. */
  keys: number[];
};

declare global {
  // biome-ignore lint/style/useConsistentTypeDefinitions: augmenting a global needs interface merging.
  interface Window {
    __bench: BenchState;
    /** The app's preload bridge (src/preload). */
    ngb: {
      invoke: (method: string, ...args: unknown[]) => Promise<unknown>;
      on: (event: string, listener: (payload: unknown) => void) => () => void;
    };
  }
}

/** Runs in the page (serialized by Playwright), so it can't close over anything. */
export function installProbe() {
  const bench: BenchState = {
    commits: 0,
    renders: 0,
    byName: {},
    count: (on) => {
      counting = on;
      bench.renders = 0;
      bench.byName = {};
      // What's already there isn't a render of the commits to come.
      if (on && lastRoot) {
        walk(lastRoot.current, false);
      }
    },
    longTasks: [],
    longFrames: [],
    keys: [],
    flush: () => {
      takeTasks(tasks.takeRecords());
      takeFrames(frames.takeRecords());
    },
  };
  window.__bench = bench;
  let counting = false;

  // Function, class, forwardRef and simple memo components: the fibers that run user code.
  const COMPONENT_TAGS = new Set([0, 1, 11, 15]);
  type Fiber = {
    tag: number;
    type: unknown;
    child: Fiber | null;
    sibling: Fiber | null;
    alternate: Fiber | null;
    memoizedProps: unknown;
    memoizedState: unknown;
  };
  const seen = new WeakMap<Fiber, { props: unknown; state: unknown }>();
  const nameOf = (fiber: Fiber) => {
    const type = fiber.type as
      | { displayName?: string; name?: string; render?: { name?: string } }
      | undefined;
    return type?.displayName ?? type?.name ?? type?.render?.name ?? "?";
  };
  /** A component rendered in this commit if its props or hook state are new since we last saw it. */
  const walk = (root: Fiber, tally = true) => {
    const stack: Fiber[] = [root];
    while (stack.length > 0) {
      const fiber = stack.pop() as Fiber;
      if (COMPONENT_TAGS.has(fiber.tag)) {
        const before =
          seen.get(fiber) ?? (fiber.alternate && seen.get(fiber.alternate));
        if (
          tally &&
          (!before ||
            before.props !== fiber.memoizedProps ||
            before.state !== fiber.memoizedState)
        ) {
          bench.renders++;
          const name = nameOf(fiber);
          bench.byName[name] = (bench.byName[name] ?? 0) + 1;
        }
        const now = { props: fiber.memoizedProps, state: fiber.memoizedState };
        seen.set(fiber, now);
        if (fiber.alternate) {
          seen.set(fiber.alternate, now);
        }
      }
      if (fiber.sibling) {
        stack.push(fiber.sibling);
      }
      if (fiber.child) {
        stack.push(fiber.child);
      }
    }
  };
  const renderers = new Map<number, unknown>();
  let lastRoot: { current: Fiber } | null = null;
  Object.assign(window, {
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true,
      renderers,
      inject(renderer: unknown) {
        renderers.set(renderers.size + 1, renderer);
        return renderers.size;
      },
      onScheduleFiberRoot() {
        // Not needed: commits are what count.
      },
      onCommitFiberRoot(_id: number, root: { current: Fiber }) {
        bench.commits++;
        lastRoot = root;
        if (counting) {
          walk(root.current);
        }
      },
      onCommitFiberUnmount() {
        // Not needed.
      },
      onPostCommitFiberRoot() {
        // Not needed.
      },
      checkDCE() {
        // Not needed.
      },
    },
  });

  const takeTasks = (entries: PerformanceEntryList) => {
    for (const entry of entries) {
      bench.longTasks.push({
        start: entry.startTime,
        duration: entry.duration,
      });
    }
  };
  type FrameEntry = PerformanceEntry & {
    blockingDuration: number;
    scripts: { invoker: string; duration: number }[];
  };
  const takeFrames = (entries: PerformanceEntryList) => {
    for (const entry of entries as FrameEntry[]) {
      bench.longFrames.push({
        duration: Math.round(entry.duration),
        blocking: Math.round(entry.blockingDuration),
        scripts: entry.scripts
          .filter(({ duration }) => duration > 5)
          .map(
            ({ invoker, duration }) => `${invoker} ${Math.round(duration)}ms`
          ),
      });
    }
  };
  const tasks = new PerformanceObserver((list) => takeTasks(list.getEntries()));
  tasks.observe({ type: "longtask", buffered: true });
  const frames = new PerformanceObserver((list) =>
    takeFrames(list.getEntries())
  );
  frames.observe({ type: "long-animation-frame", buffered: true });

  // Key press to the next frame: the rAF before it paints, then a task after.
  window.addEventListener(
    "keydown",
    (event) => {
      const pressed = event.timeStamp;
      requestAnimationFrame(() =>
        setTimeout(() => bench.keys.push(performance.now() - pressed), 0)
      );
    },
    true
  );
}
