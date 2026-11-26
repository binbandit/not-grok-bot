import { randomUUID } from "node:crypto";
import { waitFor } from "@/agent/waiters";
import type { Chat } from "@/chat";
import { readsOnly, ruleAllows } from "@/shared/approval-rules";
import type { ApprovalItem } from "@/shared/types";
import type { Store } from "@/store";

const APPROVAL_TTL_MS = 10 * 60_000;

export type ApprovalRequest = {
  botId: string;
  conversationId: string;
  signal: AbortSignal;
  tool: string;
  /** Reads after "Allow <bot> to …", e.g. "run a command". */
  title: string;
  detail: string;
  /** The rule "Always allow" saves; omit when the action can't be generalized. */
  rule?: string;
};

export function createApprovals(store: Store, chat: Chat) {
  /** Rules and project settings apply per project; bots outside projects share one scope. */
  const scopeOf = (botId: string) => store.bots.get(botId)?.projectId ?? null;

  /** Commands run without asking when the human said so for everything, or for this bot's project. */
  const commandsAllowed = (botId: string) => {
    const projectId = scopeOf(botId);
    const project = projectId ? store.projects.get(projectId) : undefined;
    return (
      store.settings().commandPolicy === "allow" ||
      project?.commandPolicy === "allow"
    );
  };

  return {
    /** Resolves true when the action may go ahead. Unanswered requests expire after 10 minutes. */
    async request(request: ApprovalRequest): Promise<boolean> {
      if (
        request.tool === "run_command" &&
        (readsOnly(request.detail) || commandsAllowed(request.botId))
      ) {
        return true;
      }
      const scope = scopeOf(request.botId);
      if (
        store.approvalRules.all().some((rule) =>
          ruleAllows(rule, {
            tool: request.tool,
            detail: request.detail,
            scope,
          })
        )
      ) {
        return true;
      }
      const item = chat.post({
        kind: "approval",
        conversationId: request.conversationId,
        botId: request.botId,
        tool: request.tool,
        title: request.title,
        detail: request.detail,
        alwaysLabel: request.rule,
        status: "pending",
      } satisfies Omit<ApprovalItem, "id" | "createdAt">);
      const outcome = await waitFor<"once" | "always" | "deny">(item.id, {
        timeoutMs: APPROVAL_TTL_MS,
        signal: request.signal,
      });
      const decision = outcome.status === "resolved" ? outcome.value : null;
      chat.update({
        ...item,
        status:
          decision === null
            ? "expired"
            : decision === "deny"
              ? "denied"
              : "allowed",
      });
      if (decision === "always" && request.rule) {
        store.approvalRules.put({
          id: randomUUID(),
          tool: request.tool,
          match: request.rule,
          scope,
          createdAt: Date.now(),
        });
      }
      return decision === "once" || decision === "always";
    },
  };
}

export type Approvals = ReturnType<typeof createApprovals>;
