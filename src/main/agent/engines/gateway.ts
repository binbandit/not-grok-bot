import { generateText, hasToolCall, isStepCount, streamText } from "ai";
import type { Engine } from "@/agent/engines/types";
import { compactOldPages } from "@/agent/history";
import { gatewayModel } from "@/gateway";
import type { Store } from "@/store";

/** Any OpenAI-compatible gateway, with the AI SDK running the loop. */
export function createGatewayEngine(store: Store): Engine {
  return {
    async *stream(request) {
      const result = streamText({
        model: gatewayModel(store, request.model),
        instructions: request.instructions,
        messages: request.messages,
        tools: request.tools,
        stopWhen: [
          isStepCount(request.maxSteps),
          ...request.endsTurn.map((name) => hasToolCall(name)),
        ],
        abortSignal: request.signal,
        // Old browser snapshots are dead weight; only the latest pages stay.
        prepareStep: ({ messages }) => {
          const compacted = compactOldPages(messages);
          return compacted ? { messages: compacted } : undefined;
        },
      });
      // Reasoning comes from models that return it (reasoning_content or reasoning in Chat Completions).
      for await (const part of result.stream) {
        if (part.type === "text-delta" || part.type === "reasoning-delta") {
          yield { type: part.type, text: part.text };
        } else if (
          part.type === "text-end" ||
          part.type === "reasoning-start" ||
          part.type === "reasoning-end"
        ) {
          yield { type: part.type };
        } else if (part.type === "finish") {
          yield {
            type: "usage",
            inputTokens: part.totalUsage.inputTokens ?? 0,
            outputTokens: part.totalUsage.outputTokens ?? 0,
          };
        } else if (part.type === "error") {
          throw part.error;
        }
      }
    },

    async complete({ model, instructions, prompt }) {
      const { text } = await generateText({
        model: gatewayModel(store, model),
        instructions,
        prompt,
      });
      return text;
    },
  };
}
