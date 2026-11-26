import { hasToolCall, isStepCount, streamText } from "ai";
import { buildHistory, compactOldPages, withTrigger } from "@/agent/history";
import type { ProjectRole } from "@/agent/instructions";
import { buildInstructions } from "@/agent/instructions";
import { createProjectTools } from "@/agent/project-tools";
import type { Run } from "@/agent/tools";
import { createTools } from "@/agent/tools";
import type { Job, LoggedJob } from "@/agent/turns";
import { createTurnLog } from "@/agent/turns";
import type { Chat } from "@/chat";
import { describeError } from "@/errors";
import { configuredModel } from "@/gateway";
import { isTaskBot } from "@/projects";
import type { Services } from "@/services";
import { findMentions } from "@/shared/mentions";
import type { Bot, BotItem, Routine } from "@/shared/types";
import { directConversationId } from "@/store";

const HISTORY_ITEMS = 80;
const MAX_STEPS = 40;
/** How many bots may be waiting on each other before the next one has to finish itself. */
const MAX_DELEGATION_DEPTH = 3;
/** How many times bots may pull each other into a group conversation per human message. */
const MAX_GROUP_HOPS = 4;
/** Streaming text reaches the window at most this often. */
const STREAM_FLUSH_MS = 50;

/** Added to a job picked back up after the app closed partway through it. */
const RESUME_NOTE =
  "[The app closed while you were in the middle of this. Your messages and tool results above show how far you got. Check where things stand, then carry on without redoing finished steps.]";

/** Splits items into those that match and those that don't. */
function partition<T>(items: T[], matches: (item: T) => boolean) {
  const yes: T[] = [];
  const no: T[] = [];
  for (const item of items) {
    (matches(item) ? yes : no).push(item);
  }
  return [yes, no] as const;
}

/** Each text segment of a run becomes its own chat bubble, streamed as it's written. */
function createBubbles(chat: Chat, conversationId: string, botId: string) {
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
        current = chat.post({
          kind: "bot",
          conversationId,
          botId,
          text: "",
          streaming: true,
        });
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
        chat.update(current);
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
  /** Set when the app quits: interrupted jobs stay logged, to resume next launch. */
  let quitting = false;
  const busy = new Set<string>();
  const running = new Map<
    string,
    { conversationId: string; controller: AbortController }
  >();
  const working = new Map<string, Map<string, number>>();
  /** When each task bot last reported to its chief, so its turn's end isn't relayed twice. */
  const reportedAt = new Map<string, number>();
  const workingSnapshot = () =>
    Object.fromEntries(
      [...working]
        .filter(([, bots]) => bots.size > 0)
        .map(([id, bots]) => [id, [...bots.keys()]])
    );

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
   * Who a bot works with: a task bot sees its chief and fellow task bots; a chief
   * sees its task bots plus the rest of the team; everyone else sees the team.
   */
  function teammatesOf(bot: Bot, bots: Bot[]) {
    const others = bots.filter((other) => other.id !== bot.id);
    if (bot.task) {
      return others.filter((other) => other.projectId === bot.projectId);
    }
    return others.filter(
      (other) => !other.task || other.task.chiefId === bot.id
    );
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
    return bot.task
      ? {
          kind: "task",
          project,
          task: bot.task,
          chiefName: store.bots.get(bot.task.chiefId)?.name ?? "your chief",
        }
      : null;
  }

  /** Everything a run needs from the store, or why it can't start. */
  async function prepare(
    bot: Bot,
    conversationId: string,
    trigger: string | null,
    signal: AbortSignal,
    chain: string[]
  ): Promise<Parameters<typeof streamText>[0] | { error: string }> {
    const configured = configuredModel(store, bot.model);
    if ("error" in configured) {
      return configured;
    }
    const settings = store.settings();
    const bots = store.bots.all();
    const byId = new Map(bots.map((other) => [other.id, other]));
    const conversation = store.conversations.get(conversationId);
    const groupWith =
      conversation?.kind === "group"
        ? conversation.botIds
            .filter((id) => id !== bot.id)
            .flatMap((id) => byId.get(id) ?? [])
        : null;

    const history = buildHistory(
      store.items.recent(conversationId, HISTORY_ITEMS),
      bot,
      byId,
      { userName: settings.userName, group: groupWith !== null }
    );
    const messages = withTrigger(history, trigger);
    if (messages.at(-1)?.role !== "user") {
      messages.push({ role: "user", content: "(It's your turn.)" });
    }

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
      vision: settings.gateway.vision,
      waitingOnMe: chain,
      markReported: () => reportedAt.set(bot.id, Date.now()),
      delegate: (to, message) =>
        delegate(bot, to, message, signal, [...chain, bot.id]),
      wake: (botId, wakeTrigger) =>
        enqueue({
          botId,
          conversationId: directConversationId(botId),
          kind: "wake",
          trigger: wakeTrigger,
          hops: 0,
        }),
    };

    return {
      model: configured.model,
      instructions: buildInstructions({
        bot,
        teammates: teammatesOf(bot, bots),
        groupWith,
        memories: store.memories
          .all()
          .filter((memory) => memory.botId === bot.id),
        routines: store.routines
          .all()
          .filter((routine) => routine.botId === bot.id),
        skills: store.skills.all(),
        userName: settings.userName,
        workspaceDir: services.workspaceFor(bot).root,
        sharedDir: services.workspace.root,
        project: projectRole(bot),
        connectorNames: connected.names,
        vision: settings.gateway.vision,
        now: new Date(),
      }),
      messages,
      tools: {
        ...createTools(services, run),
        ...createProjectTools(services, run),
        ...connected.tools,
      },
      stopWhen: [isStepCount(MAX_STEPS), hasToolCall("ask_user")],
      abortSignal: signal,
      prepareStep: ({ messages: stepMessages }) => {
        const compacted = compactOldPages(stepMessages);
        return compacted ? { messages: compacted } : undefined;
      },
    };
  }

  /** Runs one bot turn and returns everything it said. */
  async function execute(
    bot: Bot,
    conversationId: string,
    trigger: string | null,
    signal: AbortSignal,
    chain: string[]
  ) {
    const bubbles = createBubbles(chat, conversationId, bot.id);
    setWorking(conversationId, bot.id, 1);
    try {
      const prepared = await prepare(
        bot,
        conversationId,
        trigger,
        signal,
        chain
      );
      if ("error" in prepared) {
        chat.post({
          kind: "error",
          conversationId,
          botId: bot.id,
          text: prepared.error,
        });
        return "";
      }
      for await (const part of streamText(prepared).stream) {
        if (part.type === "text-delta") {
          bubbles.append(part.text);
        } else if (part.type === "text-end") {
          bubbles.finish();
        } else if (part.type === "error") {
          throw part.error;
        }
      }
    } catch (error) {
      bubbles.finish();
      if (signal.aborted && quitting) {
        return bubbles.texts.join("\n\n");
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
      bubbles.finish();
      setWorking(conversationId, bot.id, -1);
    }
    return bubbles.texts.join("\n\n");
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
    chain: string[]
  ) {
    if (chain.length > MAX_DELEGATION_DEPTH) {
      return Promise.resolve(
        `${to.name} is busy with a chain of hand-offs. Finish this yourself or ask the human.`
      );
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
    chat.post({ kind: "bot", conversationId, botId: from.id, text: message });
    // One bot never runs twice at once (two runs would trip over the same files and
    // screen). A busy bot gets the message queued and answers when it's free.
    if (busy.has(to.id)) {
      enqueue({
        botId: to.id,
        conversationId,
        kind: "wake",
        trigger: `[${from.name} sent you the message above while you were busy. Handle it now, then send ${from.name} your answer with message_bot.]`,
        hops: 0,
      });
      return Promise.resolve(
        `${to.name} is busy right now. Your message is queued and they'll message you back when they get to it. Carry on with your own work.`
      );
    }
    const trigger = `[${from.name} just sent you the message above and is waiting on your reply. Earlier messages in this chat are already handled. Do what this one asks yourself, then answer in one short message. Don't hand the work back to them.]`;
    // Stops when the asking bot stops, or when the human hits Stop in this bot's chat.
    const controller = new AbortController();
    signal.addEventListener("abort", () => controller.abort(), { once: true });
    busy.add(to.id);
    running.set(to.id, { conversationId, controller });
    return execute(
      to,
      conversationId,
      trigger,
      controller.signal,
      chain
    ).finally(() => {
      running.delete(to.id);
      busy.delete(to.id);
      void drain(to.id);
    });
  }

  async function drain(botId: string) {
    if (busy.has(botId)) {
      return;
    }
    busy.add(botId);
    try {
      for (
        let job = queues.get(botId)?.shift();
        job;
        job = queues.get(botId)?.shift()
      ) {
        const bot = store.bots.get(job.botId);
        if (!bot) {
          log.finish(job.id);
          continue;
        }
        const controller = new AbortController();
        running.set(botId, { conversationId: job.conversationId, controller });
        log.start(job.id);
        const startedAt = Date.now();
        // biome-ignore lint/performance/noAwaitInLoops: a bot answers one turn at a time, in order.
        const reply = await execute(
          bot,
          job.conversationId,
          job.trigger,
          controller.signal,
          []
        );
        running.delete(botId);
        if (!quitting) {
          log.finish(job.id);
        }
        if (!controller.signal.aborted) {
          followMentions(job, bot, reply);
          if (job.kind === "wake") {
            await relayToChief(bot, reply, startedAt);
          }
        }
      }
    } finally {
      busy.delete(botId);
    }
  }

  function enqueue(job: Job) {
    const queue = queues.get(job.botId) ?? [];
    // A pending turn in a chat already sees every newer message there, so a second
    // one for the same reason adds nothing (and @mention chains would multiply).
    if (
      (job.kind === "user" || job.kind === "mention") &&
      queue.some(
        (pending) =>
          (pending.kind === "user" || pending.kind === "mention") &&
          pending.conversationId === job.conversationId
      )
    ) {
      return;
    }
    queue.push(log.add(job));
    queues.set(job.botId, queue);
    void drain(job.botId);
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
    if (
      bot.task.status === "working" &&
      (await services.projects.noteWork(bot))
    ) {
      services.projects.setTask(bot, { status: "review" });
    }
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
    chat.post({
      kind: "bot",
      conversationId: chiefConversation,
      botId: bot.id,
      text: reply || `${bot.name} finished its turn without saying anything.`,
    });
    enqueue({
      botId: bot.task.chiefId,
      conversationId: chiefConversation,
      kind: "wake",
      trigger: `[Task bot ${bot.name} finished its turn (above). Decide what's next. If the work needs the human's review, a merge, or a decision, tell them plainly.]`,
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
      const conversation = store.conversations.get(conversationId);
      if (!conversation) {
        return;
      }
      const members = conversation.botIds.flatMap(
        (id) => store.bots.get(id) ?? []
      );
      const mentioned =
        conversation.kind === "group" ? findMentions(text, members) : [];
      const targets = mentioned.length > 0 ? mentioned : members.slice(0, 1);
      for (const bot of targets) {
        enqueue({
          botId: bot.id,
          conversationId,
          kind: "user",
          trigger: null,
          hops: 0,
        });
      }
    },

    introduce(bot: Bot) {
      enqueue({
        botId: bot.id,
        conversationId: directConversationId(bot.id),
        kind: "intro",
        trigger:
          "[You were just added to the team. Say hi in one short message and ask what to start on. Don't use tools.]",
        hops: 0,
      });
    },

    runRoutine(routine: Routine) {
      const conversationId = directConversationId(routine.botId);
      chat.post({
        kind: "event",
        conversationId,
        botId: routine.botId,
        icon: "routine",
        text: `Running routine "${routine.name}"`,
      });
      store.routines.put({ ...routine, lastRunAt: Date.now() });
      enqueue({
        botId: routine.botId,
        conversationId,
        kind: "routine",
        trigger: `[Your routine "${routine.name}" is running now. Do it end to end, then report back briefly.]\n${routine.instructions}`,
        hops: 0,
      });
    },

    stop(conversationId: string) {
      for (const [botId, queue] of queues) {
        const [dropped, kept] = partition(
          queue,
          (job) => job.conversationId === conversationId
        );
        log.finish(...dropped.map((job) => job.id));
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
      log.finish(...(queues.get(botId) ?? []).map((job) => job.id));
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
      for (const { job, started } of log.takeAll()) {
        const bot = store.bots.get(job.botId);
        if (!(bot && store.conversations.get(job.conversationId))) {
          continue;
        }
        if (!started) {
          enqueue(job);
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
        if (!job.resumed) {
          enqueue({
            ...job,
            resumed: true,
            trigger: job.trigger
              ? `${job.trigger}\n\n${RESUME_NOTE}`
              : RESUME_NOTE,
          });
        }
      }
    },

    working: workingSnapshot,
  };
}

export type Runner = ReturnType<typeof createRunner>;
