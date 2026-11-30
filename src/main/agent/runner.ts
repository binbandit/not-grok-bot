import { isAcknowledgement } from "@/agent/acknowledgements";
import {
  heldNote,
  humanStepped,
  isBackgroundJob,
  waitedMidway,
  withWaitedNote,
} from "@/agent/background-work";
import { builtinSkills, withBuiltins } from "@/agent/builtin-skills";
import type { Engine, TurnPart, TurnRequest } from "@/agent/engines/types";
import { historyLines, producedSince } from "@/agent/history";
import type { ProjectRole } from "@/agent/instructions";
import { buildInstructions, turnNote } from "@/agent/instructions";
import { createLightModels } from "@/agent/light-models";
import { PAUSED, pausedMidway, stoppingWhenPaused } from "@/agent/pause";
import { createProjectTools } from "@/agent/project-tools";
import { createProviderTurns, WaitingForPlan } from "@/agent/provider-turns";
import type { RoutineRun } from "@/agent/routine-runs";
import { createRoutineTools, startRoutineRun } from "@/agent/routine-runs";
import { createThoughts } from "@/agent/thoughts";
import type { ChatThread } from "@/agent/threads";
import {
  continueThread,
  HISTORY_ITEMS,
  keptThreads,
  noteLine,
  OLDER_LINE,
  windowOf,
} from "@/agent/threads";
import { toolRoleOf, toolsForRole } from "@/agent/tool-sets";
import type { Delegated, Run } from "@/agent/tools";
import { createTools } from "@/agent/tools";
import type { Job, LoggedJob } from "@/agent/turns";
import {
  answerTrigger,
  createTurnLog,
  foldInto,
  scopeHistory,
} from "@/agent/turns";
import type { Chat } from "@/chat";
import { isInstalled } from "@/env";
import { describeError } from "@/errors";
import { isTaskBot } from "@/projects";
import type { Services } from "@/services";
import { findMentions } from "@/shared/mentions";
import type { Bot, BotItem, Item, ModelRef, Routine } from "@/shared/types";
import { directConversationId } from "@/store";

const MAX_STEPS = 40;
/** Chats whose threads the runner remembers; prompt caches go cold in minutes anyway. */
const KEPT_THREADS = 500;
/** How many bots may be waiting on each other before the next one has to finish itself. */
const MAX_DELEGATION_DEPTH = 3;
/** How many times bots may pull each other into a group conversation per human message. */
const MAX_GROUP_HOPS = 4;
/** Streaming text reaches the window at most this often. */
const STREAM_FLUSH_MS = 50;

/** Where whether the team is paused is kept, so a pause outlasts a restart. */
const PAUSED_KEY = "paused";

/** Added to a job picked back up after the app closed partway through it. */
const RESUME_NOTE =
  "[The app closed while you were in the middle of this. Your messages and tool results above show how far you got. Check where things stand, then carry on without redoing finished steps.]";

/** A routine run in progress, which decides at its end whether it was quiet. */
type RoutineCheck = ReturnType<typeof startRoutineRun>;

/** How a queued turn ended, for whoever waits on it (such as `ngb ask`). */
export type TurnEnd =
  | {
      status: "done";
      botId: string;
      startedAt: number;
      endedAt: number;
      reply: string;
    }
  | { status: "stopped"; botId: string };

/** An attempt's stream, calling `done` once it has run to the end without being stopped. */
async function* finishing(
  parts: AsyncIterable<TurnPart>,
  signal: AbortSignal,
  done: () => void
): AsyncIterable<TurnPart> {
  yield* parts;
  if (!signal.aborted) {
    done();
  }
}

/** Splits items into those that match and those that don't. */
function partition<T>(items: T[], matches: (item: T) => boolean) {
  const yes: T[] = [];
  const no: T[] = [];
  for (const item of items) {
    (matches(item) ? yes : no).push(item);
  }
  return [yes, no] as const;
}

/**
 * Each text segment of a run becomes its own chat bubble, streamed as it's
 * written. `silent` bubbles don't mark the chat unread or notify.
 */
function createBubbles(
  chat: Chat,
  conversationId: string,
  botId: string,
  silent: boolean
) {
  const texts: string[] = [];
  let current: BotItem | null = null;
  let flushedAt = 0;
  return {
    texts,
    append(text: string) {
      if (!current) {
        if (!text.trim()) {
          return;
        }
        current = chat.post(
          {
            kind: "bot",
            conversationId,
            botId,
            text: "",
            streaming: true,
          },
          { silent }
        );
      }
      current.text += text;
      if (Date.now() - flushedAt > STREAM_FLUSH_MS) {
        flushedAt = Date.now();
        chat.update(current, { quiet: true });
      }
    },
    finish() {
      if (current) {
        current.text = current.text.trim();
        current.streaming = false;
        chat.update(current, { silent });
        texts.push(current.text);
        current = null;
      }
    },
  };
}

export function createRunner(services: Services) {
  const { store, chat, emit } = services;
  // A bot has one computer, so it takes one turn at a time across all its chats.
  // `busy` holds the bots taking a turn right now, queued or handed a message.
  const queues = new Map<string, LoggedJob[]>();
  const log = createTurnLog(store);
  /** What the last session left unfinished, read before this one adds anything. */
  const leftOver = log.entries();
  // Hands a turn to the next provider in the team's order when one turns it away.
  const providerTurns = createProviderTurns(store, chat);
  const lightModels = createLightModels(store, services.engines);
  /** Set when the app quits: interrupted jobs stay logged, to resume next launch. */
  let quitting = false;
  /** While paused, queued turns wait and running ones stop at their next step (see pause.ts). */
  let paused = store.readState<boolean>(PAUSED_KEY) ?? false;
  /** Routine runs a pause stopped partway. Each carries on with its own check, so a quiet run still folds into one line. */
  const pausedChecks = new Map<string, RoutineCheck>();
  const busy = new Set<string>();
  const running = new Map<
    string,
    {
      conversationId: string;
      controller: AbortController;
      /** The outside caller's message this turn answers, if any. */
      messageId?: string;
      /** The queued job this turn runs; delegated turns have none. */
      job?: LoggedJob;
    }
  >();
  /** Messages an outside caller (an `ngb ask`) is still waiting on the answer to. */
  const awaited = new Set<string>();
  const working = new Map<string, Map<string, number>>();
  /** When each task bot last reported to its chief, so its turn's end isn't relayed twice. */
  const reportedAt = new Map<string, number>();
  /** Each queued or running job's end, settled once it has run or been dropped. */
  const ends = new Map<string, PromiseWithResolvers<TurnEnd>>();
  const end = (job: LoggedJob, outcome: TurnEnd) => {
    ends.get(job.id)?.resolve(outcome);
    ends.delete(job.id);
  };
  /** When each held job may try again: background work waiting for its plan, or for tomorrow. */
  const parkedUntil = new Map<string, number>();
  /** Jobs dropped before they ran: they're done, and nothing resumes them. */
  const drop = (jobs: LoggedJob[]) => {
    log.finish(...jobs.map((job) => job.id));
    for (const job of jobs) {
      pausedChecks.get(job.id)?.finish(true);
      pausedChecks.delete(job.id);
      parkedUntil.delete(job.id);
      end(job, { status: "stopped", botId: job.botId });
    }
  };
  /**
   * What each bot was last shown in each chat, so the next turn's prompt can
   * start with it (see threads.ts). Only in memory: prompt caches don't
   * outlast a restart by much.
   */
  const threads = keptThreads<ChatThread>(KEPT_THREADS, () => undefined);
  let notes = 0;
  const workingSnapshot = () =>
    Object.fromEntries(
      [...working]
        .filter(([, bots]) => bots.size > 0)
        .map(([id, bots]) => [id, [...bots.keys()]])
    );

  /** Starts a bot's turn in its own chat without anyone waiting on it. */
  const wake = (botId: string, trigger: string) =>
    enqueue({
      botId,
      conversationId: directConversationId(botId),
      kind: "wake",
      trigger,
      hops: 0,
    });

  function setWorking(conversationId: string, botId: string, delta: 1 | -1) {
    const counts = working.get(conversationId) ?? new Map<string, number>();
    const next = (counts.get(botId) ?? 0) + delta;
    if (next > 0) {
      counts.set(botId, next);
    } else {
      counts.delete(botId);
    }
    working.set(conversationId, counts);
    emit("snapshot", { working: workingSnapshot() });
  }

  /**
   * Who a bot works with, for its system prompt: a task bot sees its project's
   * chief and teammates, everyone else the whole team. Task bots come and go
   * too often to list there; a chief hears where its own stand in every turn's
   * note.
   */
  function teammatesOf(bot: Bot, bots: Bot[]) {
    const others = bots.filter((other) => other.id !== bot.id && !other.task);
    return bot.task
      ? others.filter((other) => other.projectId === bot.projectId)
      : others;
  }

  function projectRole(bot: Bot): ProjectRole | null {
    const project = bot.projectId
      ? store.projects.get(bot.projectId)
      : undefined;
    if (!project) {
      return null;
    }
    if (project.chiefBotId === bot.id) {
      return {
        kind: "chief",
        project,
        taskBots: services.projects.taskBotsOf(project.id),
      };
    }
    if (bot.task) {
      return {
        kind: "task",
        project,
        task: bot.task,
        chiefName: store.bots.get(bot.task.chiefId)?.name ?? "your chief",
      };
    }
    return {
      kind: "teammate",
      project,
      chiefName: store.bots.get(project.chiefBotId)?.name ?? "the chief",
    };
  }

  /** Everything a run on `model` needs from the store, or why it can't start. */
  async function prepare(
    bot: Bot,
    { provider, model, effort }: ModelRef,
    conversationId: string,
    trigger: string | null,
    signal: AbortSignal,
    chain: string[],
    routineRun?: RoutineRun,
    pausable?: AbortController,
    job?: LoggedJob,
    background = false
  ): Promise<{ engine: Engine; request: TurnRequest }> {
    const settings = store.settings();
    // Claude and ChatGPT models always see images; a gateway model only if it says so.
    const vision = provider !== "gateway" || settings.gateway.vision;
    const bots = store.bots.all();
    const byId = new Map(bots.map((other) => [other.id, other]));
    const conversation = store.conversations.get(conversationId);
    const groupWith =
      conversation?.kind === "group"
        ? conversation.botIds
            .filter((id) => id !== bot.id)
            .flatMap((id) => byId.get(id) ?? [])
        : null;

    // The chat as the bot reads it, carrying on from what it was shown last
    // turn when that still lines up, so the prompt starts the same way.
    const key = `${bot.id}:${conversationId}`;
    const thread = threads.get(key);
    const window = windowOf(
      store.items.history(conversationId, HISTORY_ITEMS + 1),
      thread?.anchor
    );
    const reading = { userName: settings.userName, group: groupWith !== null };
    // Retired task bots' reports still say who sent them.
    const names = {
      get: (id: string) => byId.get(id) ?? store.formerBots.get(id),
    };
    const lines = [
      ...(window.older ? [OLDER_LINE] : []),
      ...historyLines(
        scopeHistory(window.items, job?.messageId, answeredByOthers(bot.id)),
        bot,
        names,
        reading
      ),
    ];
    const carried = continueThread(thread, lines);
    const history = carried?.lines ?? lines;
    // An engine's own thread holds the last turn only if it took that turn.
    const since =
      carried && thread?.by.provider === provider && thread.by.model === model
        ? carried.since
        : null;
    const role = projectRole(bot);
    const note = turnNote({ trigger, now: new Date(), project: role });
    const startedAt = Date.now();
    /** Remembers what this attempt was shown and what the bot added, once it has run to the end. */
    const remember = () => {
      threads.set(key, {
        anchor: window.items[0]?.id,
        lines: [...history, noteLine(++notes, note)],
        produced: producedSince(
          store.items.history(conversationId, HISTORY_ITEMS),
          bot,
          names,
          reading,
          startedAt
        ),
        by: { provider, model },
      });
    };

    const connected = await services.connectors.toolsFor(bot);
    for (const failure of connected.failures) {
      chat.post({
        kind: "event",
        conversationId,
        botId: bot.id,
        icon: "connector",
        text: `Couldn't reach ${failure}`,
      });
    }
    const run: Run = {
      bot,
      conversationId,
      signal,
      vision,
      waitingOnMe: chain,
      answering: job?.messageId,
      markReported: () => reportedAt.set(bot.id, Date.now()),
      delegate: (to, message) =>
        delegate(bot, to, message, signal, [...chain, bot.id], background),
      wake,
    };

    const workspaceDir = services.workspaceFor(bot).root;
    const skills = withBuiltins(store.skills.all(), builtinSkills(isInstalled));
    const memories = store.memories
      .all()
      .filter((memory) => memory.botId === bot.id);
    // Each role gets only the tools it uses: every definition rides along with every model call.
    const tools = toolsForRole(
      {
        ...createTools(services, run),
        ...createProjectTools(services, run),
        ...createRoutineTools(services, routineRun),
        ...connected.tools,
        ...services.mods.toolsFor(run),
      },
      toolRoleOf(
        bot,
        bot.projectId ? store.projects.get(bot.projectId) : undefined
      ),
      { skills: skills.length, memories: memories.length }
    );
    const request: TurnRequest = {
      model,
      effort,
      background,
      instructions: buildInstructions({
        bot,
        teammates: teammatesOf(bot, bots),
        groupWith,
        memories,
        routines: store.routines
          .all()
          .filter((routine) => routine.botId === bot.id),
        skills,
        toolNames: Object.keys(tools),
        userName: settings.userName,
        workspaceDir,
        sharedDir: services.workspace.root,
        project: role,
        connectorNames: connected.names,
        vision,
      }),
      history,
      note,
      thread: { key, since },
      tools: pausable
        ? stoppingWhenPaused(
            tools,
            () => paused,
            () => pausable.abort(PAUSED)
          )
        : tools,
      // A task bot's report is its last word on the work; the chief takes it
      // from there. A reaction is the whole answer to what it reacts to.
      endsTurn: ["ask_user", "nothing_to_report", "report_to_chief", "react"],
      maxSteps: MAX_STEPS,
      cwd: workspaceDir,
      signal,
    };
    const engine = services.engines[provider];
    return {
      engine: {
        ...engine,
        stream: (turn) => finishing(engine.stream(turn), turn.signal, remember),
      },
      request,
    };
  }

  /**
   * Runs one bot turn and returns everything it said. A turn the human didn't
   * start is silent for a project's bots: task bots and chiefs talking among
   * themselves shouldn't buzz the human once per task. A `pausable` turn stops
   * at its next step when the team is paused. A `background` one never moves
   * to another plan: `waiting` says its own was out (see background-work.ts).
   */
  async function execute(
    bot: Bot,
    conversationId: string,
    trigger: string | null,
    signal: AbortSignal,
    chain: string[],
    routineRun?: RoutineRun,
    silent = false,
    pausable?: AbortController,
    job?: LoggedJob,
    background = false
  ): Promise<{ reply: string; waiting: WaitingForPlan | null }> {
    const bubbles = createBubbles(chat, conversationId, bot.id, silent);
    const thoughts = createThoughts(chat, conversationId, bot.id);
    const startedAt = Date.now();
    setWorking(conversationId, bot.id, 1);
    try {
      await providerTurns.run({
        bot,
        conversationId,
        signal,
        // Once the human answers one of its approvals, they're watching this turn.
        background: () =>
          background &&
          !humanStepped(
            store.items.recent(conversationId, 40),
            bot.id,
            startedAt
          ),
        routineId: routineRun?.routine.id,
        prepare: async (model, note) =>
          prepare(
            bot,
            // A light routine (a quick check) runs on the provider's light
            // model, and other background work at low effort.
            await lightModels.for(model, {
              light: routineRun?.routine.light === true,
              background,
            }),
            conversationId,
            [trigger, note].filter(Boolean).join("\n\n") || null,
            signal,
            chain,
            routineRun,
            pausable,
            job,
            background
          ),
        onPart: (part) => {
          switch (part.type) {
            case "text-delta":
              // Thoughts sit above the reply they led to; any after it get their own line.
              if (part.text.trim()) {
                thoughts.finish();
              }
              bubbles.append(part.text);
              break;
            case "text-end":
              bubbles.finish();
              break;
            case "reasoning-start":
              thoughts.start();
              break;
            case "reasoning-delta":
              thoughts.append(part.text);
              break;
            case "reasoning-end":
              thoughts.end();
              break;
          }
        },
        onCutOff: () => {
          thoughts.finish();
          bubbles.finish();
        },
      });
    } catch (error) {
      thoughts.finish();
      bubbles.finish();
      // Background work waiting for its plan picks up later.
      if (error instanceof WaitingForPlan) {
        return { reply: bubbles.texts.join("\n\n"), waiting: error };
      }
      // Quitting and pausing aren't the human pressing Stop: the turn picks up later.
      if (signal.aborted && (quitting || signal.reason === PAUSED)) {
        return { reply: bubbles.texts.join("\n\n"), waiting: null };
      }
      chat.post(
        signal.aborted
          ? {
              kind: "event",
              conversationId,
              botId: bot.id,
              icon: "info",
              text: `${bot.name} stopped`,
            }
          : {
              kind: "error",
              conversationId,
              botId: bot.id,
              text: describeError(error),
            }
      );
    } finally {
      thoughts.finish();
      bubbles.finish();
      setWorking(conversationId, bot.id, -1);
    }
    return { reply: bubbles.texts.join("\n\n"), waiting: null };
  }

  /**
   * Bot-to-bot messages run right away (not queued), so two bots waiting on
   * each other can't deadlock. `chain` lists the bots already waiting, outermost first.
   */
  function delegate(
    from: Bot,
    to: Bot,
    message: string,
    signal: AbortSignal,
    chain: string[],
    /** Whether the asking turn is background work, which theirs is part of. */
    background: boolean
  ): Promise<Delegated> {
    // Thanks need no answer: they're delivered, and nobody spends a turn on them.
    const thanks = isAcknowledgement(message);
    if (chain.length > MAX_DELEGATION_DEPTH && !thanks) {
      return Promise.resolve({
        status: "refused",
        note: `${to.name} is busy with a chain of hand-offs. Finish this yourself or ask the human.`,
      });
    }
    const conversationId = directConversationId(to.id);
    chat.post({
      kind: "event",
      conversationId,
      botId: from.id,
      icon: "message-in",
      text: `Message from ${from.name}`,
      targetBotId: from.id,
    });
    // Between a project's bots, messages are their business, not the human's.
    const posted = chat.post(
      { kind: "bot", conversationId, botId: from.id, text: message },
      { silent: to.projectId !== undefined || thanks }
    );
    if (thanks) {
      return Promise.resolve({
        status: "delivered",
        note: `Delivered. ${to.name} doesn't need to answer that, so they weren't interrupted.`,
      });
    }
    /**
     * Queues the message for a turn of their own later, with `note` for the
     * sender. A turn its plan cut off `partway` carries on from where it got.
     */
    const queueIt = (note: string, partway = false): Delegated => {
      const later: Job = {
        botId: to.id,
        conversationId,
        kind: "message",
        trigger: `[${from.name} sent you the message above while you were busy. If what you've done since already answers it, end your turn without replying. Otherwise handle it now and send ${from.name} your answer with message_bot.]`,
        hops: 0,
        background,
      };
      enqueue(
        partway ? { ...later, trigger: withWaitedNote(later.trigger) } : later
      );
      return { status: "queued", note };
    };
    // One bot never runs twice at once (two runs would trip over the same files and
    // screen). A busy bot gets the message queued and answers when it's free.
    if (busy.has(to.id)) {
      return Promise.resolve(
        queueIt(
          `${to.name} is busy right now. Your message is queued and they'll message you back if it still needs an answer. Carry on with your own work, or end your turn.`
        )
      );
    }
    // So does one whose background work is held: its plan is out, or today's cap is used.
    const held = background ? providerTurns.hold(to) : null;
    if (held) {
      return Promise.resolve(queueIt(heldNote(to.name, held)));
    }
    const trigger = `[${from.name} just sent you the message above and is waiting on your reply. Earlier messages in this chat are already handled. Do what this one asks yourself, then answer in one short message. Don't hand the work back to them.]`;
    // Written down like any turn, so it's picked back up if the app closes partway.
    const logged = log.add(
      {
        botId: to.id,
        conversationId,
        kind: "message",
        trigger,
        hops: 0,
        repliesTo: from.id,
      },
      { started: true }
    );
    // Stops when the asking bot stops, or when the human hits Stop in this bot's chat.
    const controller = new AbortController();
    signal.addEventListener("abort", () => controller.abort(signal.reason), {
      once: true,
    });
    busy.add(to.id);
    running.set(to.id, { conversationId, controller });
    return execute(
      to,
      conversationId,
      trigger,
      controller.signal,
      chain,
      undefined,
      to.projectId !== undefined,
      undefined,
      undefined,
      background
    )
      .then(({ reply, waiting }): Delegated => {
        if (!waiting) {
          const reaction = store.items
            .get(posted.id)
            ?.reactions?.find((each) => each.botId === to.id)?.emoji;
          return {
            status: "replied",
            reply,
            ...(reaction ? { reaction } : {}),
          };
        }
        // Their plan ran out partway: the message waits in line until it's back.
        const hold = providerTurns.hold(to);
        return queueIt(
          hold
            ? heldNote(to.name, hold)
            : `${to.name} couldn't take it right now. Your message is queued and they'll message you back if it still needs an answer.`,
          waiting.partway
        );
      })
      .finally(() => {
        if (!quitting) {
          log.finish(logged.id);
        }
        running.delete(to.id);
        busy.delete(to.id);
        void drain(to.id);
      });
  }

  /** Runs one queued turn, records how it ended, then follows up (mentions, the chief). */
  async function runJob(botId: string, job: LoggedJob) {
    const bot = store.bots.get(job.botId);
    const routine = job.routineId
      ? store.routines.get(job.routineId)
      : undefined;
    if (!bot || (job.routineId && !routine)) {
      drop([job]);
      return;
    }
    if (heldBack(botId, bot, job)) {
      return;
    }
    const controller = new AbortController();
    running.set(botId, {
      conversationId: job.conversationId,
      controller,
      messageId: job.messageId,
      job,
    });
    log.start(job.id);
    const startedAt = Date.now();
    const check = routine
      ? (pausedChecks.get(job.id) ?? startRoutineRun(services, routine))
      : null;
    pausedChecks.delete(job.id);
    const { reply, waiting } = await execute(
      bot,
      job.conversationId,
      [check?.trigger, job.trigger].filter(Boolean).join("\n\n") || null,
      controller.signal,
      [],
      check?.run,
      bot.projectId !== undefined &&
        (job.kind === "wake" || job.kind === "message") &&
        !job.withHuman,
      controller,
      job,
      isBackgroundJob(job)
    );
    running.delete(botId);
    if (waiting) {
      waitForPlan(botId, bot, job, waiting, check);
      return;
    }
    if (controller.signal.reason === PAUSED) {
      pausedPartway(botId, job, check);
      return;
    }
    check?.finish(controller.signal.aborted);
    if (!quitting) {
      log.finish(job.id);
    }
    end(
      job,
      controller.signal.aborted
        ? { status: "stopped", botId }
        : { status: "done", botId, startedAt, endedAt: Date.now(), reply }
    );
    if (!controller.signal.aborted) {
      followMentions(job, bot, reply);
      if (job.kind === "wake") {
        await relayToChief(bot, reply, startedAt);
      }
    }
  }

  /** The next job a bot should take, unless the team is paused: the first one that isn't held. */
  function nextJob(botId: string) {
    const queue = queues.get(botId);
    if (paused || !queue) {
      return;
    }
    const now = Date.now();
    const index = queue.findIndex(
      (queued) => (parkedUntil.get(queued.id) ?? 0) <= now
    );
    const [job] = index < 0 ? [] : queue.splice(index, 1);
    if (job) {
      parkedUntil.delete(job.id);
    }
    return job;
  }

  /** Still logged and still awaited: a turn a pause stopped goes back to the front of the queue for Resume. */
  function pausedPartway(
    botId: string,
    job: LoggedJob,
    check: RoutineCheck | null
  ) {
    if (check) {
      pausedChecks.set(job.id, check);
    }
    queues.set(botId, [pausedMidway(job), ...(queues.get(botId) ?? [])]);
  }

  /** Parks background work that can't run now (its plan is out, or today's cap is used); whether it did. */
  function heldBack(botId: string, bot: Bot, job: LoggedJob) {
    const hold = isBackgroundJob(job) ? providerTurns.hold(bot) : null;
    if (hold) {
      park(botId, job, hold.retryAt);
    }
    return hold !== null;
  }

  /**
   * Background work its plan turned away: back in line until the plan is
   * back. Its routine run ends here, so the chat isn't held back for hours;
   * it starts afresh then.
   */
  function waitForPlan(
    botId: string,
    bot: Bot,
    job: LoggedJob,
    waiting: WaitingForPlan,
    check: RoutineCheck | null
  ) {
    check?.finish(true);
    const parked = waiting.partway ? waitedMidway(job) : job;
    log.requeue(parked);
    park(botId, parked, providerTurns.hold(bot)?.retryAt ?? Date.now());
  }

  /**
   * Holds background work at the front of its bot's line, after any already
   * held, until `until`; the bot takes its other turns (the human's messages)
   * meanwhile. A routine's later runs fold into the held one, so they don't pile up.
   */
  function park(botId: string, job: LoggedJob, until: number) {
    const at = Math.max(until, Date.now() + 1000);
    const queue = queues.get(botId) ?? [];
    const free = queue.findIndex((queued) => !parkedUntil.has(queued.id));
    queue.splice(free < 0 ? queue.length : free, 0, job);
    queues.set(botId, queue);
    parkedUntil.set(job.id, at);
    setTimeout(() => void drain(botId), at - Date.now()).unref();
  }

  async function drain(botId: string) {
    if (busy.has(botId) || paused) {
      return;
    }
    busy.add(botId);
    try {
      for (let job = nextJob(botId); job; job = nextJob(botId)) {
        // biome-ignore lint/performance/noAwaitInLoops: a bot answers one turn at a time, in order.
        await runJob(botId, job);
      }
    } finally {
      busy.delete(botId);
    }
    services.projects.wentIdle(botId);
  }

  /** Puts a logged job in its bot's line and starts the bot if it's free. */
  function queueUp(logged: LoggedJob) {
    ends.set(logged.id, Promise.withResolvers());
    const queue = queues.get(logged.botId) ?? [];
    queue.push(logged);
    queues.set(logged.botId, queue);
    void drain(logged.botId);
    return logged;
  }

  /**
   * Where a new job goes in its bot's line: folded into a turn already
   * running or waiting that will see it anyway (see foldInto), or queued.
   */
  const fold = (job: Job) =>
    foldInto(queues.get(job.botId) ?? [], job, {
      running: running.get(job.botId)?.job,
      parked: (id) => parkedUntil.has(id),
    });

  /**
   * Puts a job in its bot's line, or folds it into the turn that will handle
   * it, and returns that turn. `logged` is a job already written down (one
   * the last session left), which goes once it has folded into another.
   */
  function place(job: Job, logged?: LoggedJob): LoggedJob {
    const folded = fold(job);
    if (!folded) {
      return queueUp(logged ?? log.add(job));
    }
    if (folded.as !== folded.into) {
      const queue = queues.get(job.botId) ?? [];
      queues.set(
        job.botId,
        queue.map((queued) => (queued === folded.into ? folded.as : queued))
      );
      log.update(folded.as);
    }
    if (logged) {
      log.finish(logged.id);
    }
    return folded.as;
  }

  /** Queues a job and returns the one that will handle it (a pending turn may already cover it). */
  const enqueue = (job: Job) => place(job);

  /** Messages that other queued turns of a bot will answer, so its current turn leaves them be. */
  const answeredByOthers = (botId: string) =>
    new Set(queues.get(botId)?.flatMap((queued) => queued.messageId ?? []));

  /**
   * The trigger for a turn picked back up after the app closed partway
   * through it. `answering` are the teammates picking up an answer to this
   * bot's message_bot, so it waits for those instead of asking again.
   */
  function resumeTrigger(job: Job, answering: readonly Bot[] = []) {
    if (job.repliesTo === undefined) {
      const pending =
        answering.length > 0
          ? `\n\n[${answering.map((teammate) => teammate.name).join(" and ")} ${answering.length === 1 ? "is" : "are"} still on what you asked and will message you the answer. Don't ask again.]`
          : "";
      return `${job.trigger ? `${job.trigger}\n\n` : ""}${RESUME_NOTE}${pending}`;
    }
    // Whoever handed this over stopped waiting when the app closed.
    const waiting = store.bots.get(job.repliesTo);
    return waiting
      ? `[${waiting.name} sent you the message above and was waiting on your reply. They've stopped waiting, so once you're done, send ${waiting.name} your answer with message_bot.]\n\n${RESUME_NOTE}`
      : RESUME_NOTE;
  }

  /** Settles when a job just returned by `enqueue` has ended. */
  const ended = (job: LoggedJob) =>
    ends.get(job.id)?.promise ??
    Promise.resolve<TurnEnd>({ status: "stopped", botId: job.botId });

  /** Routes a new human message to whoever should answer it, and returns their turns. */
  function route(conversationId: string, text: string) {
    const conversation = store.conversations.get(conversationId);
    if (!conversation) {
      return [];
    }
    const members = conversation.botIds.flatMap(
      (id) => store.bots.get(id) ?? []
    );
    const mentioned =
      conversation.kind === "group" ? findMentions(text, members) : [];
    const targets = mentioned.length > 0 ? mentioned : members.slice(0, 1);
    return targets.map((bot) =>
      enqueue({
        botId: bot.id,
        conversationId,
        kind: "user",
        trigger: null,
        hops: 0,
      })
    );
  }

  /**
   * A task bot should report_to_chief when it finishes an assignment. If its
   * turn ends without a report, its last words go to the chief anyway, so the
   * chief always hears back.
   */
  async function relayToChief(bot: Bot, reply: string, startedAt: number) {
    if (!isTaskBot(bot)) {
      return;
    }
    // Finishing an assignment with work of its own on the branch means it's waiting to be merged.
    await services.projects.settle(bot);
    const chiefConversation = directConversationId(bot.task.chiefId);
    const reported = (reportedAt.get(bot.id) ?? 0) >= startedAt;
    if (reported || !store.bots.get(bot.task.chiefId)) {
      return;
    }
    chat.post({
      kind: "event",
      conversationId: chiefConversation,
      botId: bot.id,
      icon: "message-in",
      text: `Message from ${bot.name}`,
      targetBotId: bot.id,
    });
    chat.post(
      {
        kind: "bot",
        conversationId: chiefConversation,
        botId: bot.id,
        text: reply || `${bot.name} finished its turn without saying anything.`,
      },
      { silent: true }
    );
    enqueue({
      botId: bot.task.chiefId,
      conversationId: chiefConversation,
      kind: "wake",
      trigger: `[Task bot ${bot.name} finished its turn (above) without reporting. Decide what's next: if it's done, review it and approve_task_bot or request_changes. The human hears about finished work in your digest, so don't message them about it.]`,
      hops: 0,
    });
  }

  /** In group chats, a bot @mentioning a teammate hands them the floor. */
  function followMentions(job: Job, bot: Bot, reply: string) {
    const conversation = store.conversations.get(job.conversationId);
    if (
      conversation?.kind !== "group" ||
      !reply ||
      job.hops >= MAX_GROUP_HOPS
    ) {
      return;
    }
    const members = conversation.botIds
      .flatMap((id) => store.bots.get(id) ?? [])
      .filter((member) => member.id !== bot.id);
    // "Thanks @Researcher" hands nobody the floor.
    if (isAcknowledgement(reply)) {
      return;
    }
    for (const mentioned of findMentions(reply, members)) {
      enqueue({
        botId: mentioned.id,
        conversationId: conversation.id,
        kind: "mention",
        trigger: null,
        hops: job.hops + 1,
      });
    }
  }

  return {
    /** Routes a new human message to whoever should answer it. */
    onUserMessage(conversationId: string, text: string) {
      route(conversationId, text);
    },

    /**
     * Queues a turn of its own for a bot to answer a message an outside caller
     * sent, and settles once it ends. Until `release`, what that turn says
     * doesn't mark the chat unread or notify: whoever asked is reading it.
     */
    awaitReply(botId: string, conversationId: string, messageId: string) {
      const message = store.items.get(messageId);
      awaited.add(messageId);
      const job = enqueue({
        botId,
        conversationId,
        kind: "user",
        trigger: message?.kind === "user" ? answerTrigger(message) : null,
        hops: 0,
        messageId,
      });
      return {
        ended: ended(job),
        release: () => {
          awaited.delete(messageId);
        },
      };
    },

    /** Whether an item is part of a reply an outside caller is waiting to read. */
    isAwaited(item: Item) {
      if (item.kind !== "bot" && item.kind !== "file") {
        return false;
      }
      const turn = running.get(item.botId);
      return (
        turn?.conversationId === item.conversationId &&
        turn.messageId !== undefined &&
        awaited.has(turn.messageId)
      );
    },

    wake,

    /** A new bot's first turn: a hello, or whatever `trigger` asks first (a chief studies its repo). */
    introduce(bot: Bot, trigger?: string) {
      // A bot hired with routines already knows its job, so it says what it'll watch.
      const hasRoutines = store.routines
        .all()
        .some((routine) => routine.botId === bot.id);
      enqueue({
        botId: bot.id,
        conversationId: directConversationId(bot.id),
        kind: "intro",
        trigger:
          trigger ??
          (hasRoutines
            ? "[You were just added to the team. Say hi in one short message: what you'll keep an eye on and how often. Don't use tools.]"
            : "[You were just added to the team. Say hi in one short message and ask what to start on. Don't use tools.]"),
        hops: 0,
      });
    },

    /** Queues a routine run; it says what it's doing once it starts (see routine-runs.ts). */
    runRoutine(routine: Routine) {
      store.routines.put({ ...routine, lastRunAt: Date.now() });
      enqueue({
        botId: routine.botId,
        conversationId: directConversationId(routine.botId),
        kind: "routine",
        routineId: routine.id,
        trigger: null,
        hops: 0,
      });
    },

    stop(conversationId: string) {
      for (const [botId, queue] of queues) {
        const [dropped, kept] = partition(
          queue,
          (job) => job.conversationId === conversationId
        );
        drop(dropped);
        queues.set(botId, kept);
      }
      for (const turn of running.values()) {
        if (turn.conversationId === conversationId) {
          turn.controller.abort();
        }
      }
    },

    /** Stops everything a bot is doing or has queued, in every chat (it's being removed). */
    stopBot(botId: string) {
      drop(queues.get(botId) ?? []);
      queues.delete(botId);
      running.get(botId)?.controller.abort();
    },

    /** Resumes the bot that asked a question once the human answers it. */
    answer(botId: string, conversationId: string) {
      enqueue({ botId, conversationId, kind: "user", trigger: null, hops: 0 });
    },

    /** Stops everything as the app quits. What was unfinished picks up next launch. */
    stopAll() {
      quitting = true;
      // Still logged, so they resume next launch; only the waiters let go.
      for (const job of [...queues.values()].flat()) {
        end(job, { status: "stopped", botId: job.botId });
      }
      queues.clear();
      for (const turn of running.values()) {
        turn.controller.abort();
      }
    },

    /**
     * Queues what the last session left unfinished. A job cut off partway resumes
     * once; if it's cut off again (it may be what brought the app down), it waits
     * for the human.
     */
    resumeUnfinished() {
      // Each job leaves the log only once what becomes of it is settled, so a
      // crash partway through this picks up the rest next time.
      const restore = (job: LoggedJob) => place(job, job);
      for (const { job, started } of leftOver) {
        const bot = store.bots.get(job.botId);
        if (!(bot && store.conversations.get(job.conversationId))) {
          log.finish(job.id);
          continue;
        }
        if (!started) {
          restore(job);
          continue;
        }
        chat.post({
          kind: "event",
          conversationId: job.conversationId,
          botId: bot.id,
          icon: "info",
          text: job.resumed
            ? `${bot.name} was interrupted again. Send a message to pick it back up.`
            : `${bot.name} is picking up where it left off`,
        });
        if (job.resumed) {
          log.finish(job.id);
          continue;
        }
        const answering = leftOver.flatMap(({ job: other, started: going }) =>
          going && other.repliesTo === job.botId && !other.resumed
            ? (store.bots.get(other.botId) ?? [])
            : []
        );
        const resumed = {
          ...job,
          resumed: true,
          trigger: resumeTrigger(job, answering),
        };
        log.requeue(resumed);
        restore(resumed);
      }
    },

    working: workingSnapshot,

    /** Whether the team is paused: nothing new starts until it's resumed. */
    paused: () => paused,

    /**
     * Pauses or resumes the whole team. Paused, queued turns (messages,
     * routines, wakes) wait and running ones stop at their next step; resuming
     * picks all of it up, in order. Survives a restart.
     */
    setPaused(pause: boolean) {
      if (pause === paused) {
        return;
      }
      paused = pause;
      store.writeState(PAUSED_KEY, pause);
      emit("snapshot", { paused: pause });
      if (!pause) {
        for (const botId of queues.keys()) {
          void drain(botId);
        }
      }
    },

    /** Whether a bot has no turn running or waiting. */
    isIdle: (botId: string) => !(busy.has(botId) || queues.get(botId)?.length),
  };
}

export type Runner = ReturnType<typeof createRunner>;
