import { Check, Copy, Loader2, SquareTerminal } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Group, IconButton, Row } from "@/components/ui";
import { api } from "@/lib/bridge";
import { useStore } from "@/lib/store";
import type { NgbCommand } from "@/shared/api";

// Settings → Developer: the `ngb` command, so the team is reachable from
// terminals, scripts, CI and other agents.

const SAFE_WORD = /^[\w./~-]+$/u;
/** A bot's name or a path as it would be typed in a shell. */
const quoted = (word: string) => (SAFE_WORD.test(word) ? word : `"${word}"`);
const COPIED_MS = 1500;

/** One line of shell (or config) to copy, in a row of its own. */
function CopyLine({ label, text }: { label?: string; text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Row className="items-start">
      <span className="min-w-0 flex-1 py-1">
        {label ? (
          <span className="text-fg-2 mb-1 block text-[12px]">{label}</span>
        ) : null}
        <code className="selectable block font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
          {text}
        </code>
      </span>
      <IconButton
        className="text-fg-3 hover:text-fg size-7"
        label={copied ? "Copied" : "Copy"}
        onClick={() => {
          void navigator.clipboard.writeText(text);
          setCopied(true);
        }}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </IconButton>
    </Row>
  );
}

const STATE_NOTE: Record<NgbCommand["state"], string | null> = {
  installed: null,
  missing: null,
  stale: "It points at a copy of the app that moved. Install again to fix it.",
  taken: "Another program already uses that name there.",
};

export function Developer() {
  const bots = useStore((state) => state.bots);
  const [command, setCommand] = useState<NgbCommand | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.ngbCommand().then(setCommand);
  }, []);

  const installed = command?.state === "installed";
  const toggle = async () => {
    setBusy(true);
    setError(null);
    const next = installed
      ? await api.removeNgbCommand()
      : await api.installNgbCommand();
    setBusy(false);
    if ("error" in next) {
      setError(next.error);
    } else {
      setCommand(next);
    }
  };

  // Examples name the human's own bots, so they work as pasted.
  const someone =
    bots.find((bot) => !(bot.task || bot.projectId))?.name ?? "Builder";
  const chief = bots.find((bot) => bot.projectId && !bot.task)?.name ?? someone;
  const absolute = command?.absolute ?? "ngb";
  const note = command ? STATE_NOTE[command.state] : null;

  return (
    <>
      <Group
        caption={
          command
            ? `${installed ? "" : `Installs a link at ${command.link}. `}It works while Not Grok Bot is open, and everything it sends shows in the bot's chat.`
            : " "
        }
      >
        <Row>
          <SquareTerminal className="text-fg-2" size={16} />
          <span className="min-w-0 flex-1">
            <span className="block">The ngb command</span>
            <span className="text-fg-3 block text-[12px]">
              {error ??
                note ??
                (installed
                  ? `Linked at ${command.link}`
                  : "Message your bots from terminals, scripts and CI")}
            </span>
          </span>
          <Button
            disabled={!command || busy}
            onClick={() => void toggle()}
            size="sm"
            variant={installed ? "secondary" : "primary"}
          >
            {busy ? <Loader2 className="animate-spin" size={13} /> : null}
            {installed ? "Remove" : "Install"}
          </Button>
        </Row>
        {installed && command.pathLine ? (
          <CopyLine
            label="Its folder isn't on your PATH yet. Run this once, then open a new terminal:"
            text={command.pathLine}
          />
        ) : null}
      </Group>

      <Group title="Try it">
        <CopyLine
          text={`ngb ask ${quoted(someone)} "what are you working on?"`}
        />
        <CopyLine
          text={`npm test 2>&1 | ngb ask ${quoted(someone)} "why does this fail?"`}
        />
        <CopyLine
          text={`gh issue list --label ready | ngb tell ${quoted(chief)}`}
        />
        <CopyLine text="ngb status" />
      </Group>

      <Group
        caption="Agents can list your bots, ask them, hand them work and read their chats. What they send is marked as from them."
        title="Other agents, over MCP"
      >
        <CopyLine
          label="Claude Code"
          text={`claude mcp add --scope user ngb -- ${quoted(absolute)} mcp`}
        />
        <CopyLine
          label="Codex, in ~/.codex/config.toml"
          text={`[mcp_servers.ngb]\ncommand = ${JSON.stringify(absolute)}\nargs = ["mcp"]\ntool_timeout_sec = 600`}
        />
      </Group>
    </>
  );
}
