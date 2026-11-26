import { expect, test } from "bun:test";
import { tool } from "ai";
import { z } from "zod";
import { runTool } from "@/agent/engines/bridge";
import { PAUSE_NOTE, pausedMidway, stoppingWhenPaused } from "@/agent/pause";
import type { LoggedJob } from "@/agent/turns";

const job: LoggedJob = {
  id: "job",
  botId: "bot",
  conversationId: "dm:bot",
  kind: "wake",
  trigger: "[Your chief assigned you this task. Start now.]",
  hops: 0,
};

test("a turn stopped by a pause picks up with a note, added once however often it's paused", () => {
  const once = pausedMidway(job);
  expect(once.id).toBe(job.id);
  expect(once.trigger).toBe(`${job.trigger}\n\n${PAUSE_NOTE}`);
  expect(pausedMidway(once)).toEqual(once);
  expect(pausedMidway({ ...job, trigger: null }).trigger).toBe(PAUSE_NOTE);
});

test("paused, the next step ends the turn instead of running", async () => {
  const ran: string[] = [];
  let paused = false;
  let stops = 0;
  const tools = stoppingWhenPaused(
    {
      run_command: tool({
        inputSchema: z.object({ command: z.string() }),
        execute: ({ command }) => {
          ran.push(command);
          return "ok";
        },
      }),
    },
    () => paused,
    () => {
      stops += 1;
    }
  );
  // The way Claude, Codex and Copilot call a bot's tools; the gateway calls execute the same way.
  const run = (command: string) =>
    tools.run_command
      ? runTool(
          tools.run_command,
          { command },
          command,
          new AbortController().signal
        )
      : Promise.reject(new Error("The tool went missing"));

  expect((await run("git status")).parts).toEqual([
    { type: "text", text: "ok" },
  ]);
  paused = true;
  await run("git push");
  expect(ran).toEqual(["git status"]);
  expect(stops).toBe(1);
  // Resumed, steps run again.
  paused = false;
  await run("git push");
  expect(ran).toEqual(["git status", "git push"]);
});
