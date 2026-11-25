import { useEffect } from "react";
import { ComputerPanel } from "@/components/computer";
import { ConversationView } from "@/components/conversation";
import { DetailsPanel } from "@/components/details";
import { DialogHost } from "@/components/dialog";
import { FileViewer } from "@/components/file-viewer";
import { MarkGlyph } from "@/components/mark";
import { MenuHost } from "@/components/menu";
import { CreateBotModal, NewChatModal } from "@/components/new-chat";
import { Onboarding } from "@/components/onboarding";
import { SettingsModal, SkillModal } from "@/components/settings";
import { Sidebar } from "@/components/sidebar";
import { actions, useSelectedConversation, useStore } from "@/lib/store";

function Modals() {
  const modal = useStore((state) => state.modal);
  switch (modal?.kind) {
    case "settings":
      return <SettingsModal tab={modal.tab} />;
    case "new-chat":
      return <NewChatModal />;
    case "create-bot":
      return <CreateBotModal />;
    case "file":
      return <FileViewer path={modal.path} />;
    case "skill":
      return (
        <SkillModal key={modal.skillId ?? "new"} skillId={modal.skillId} />
      );
    default:
      return null;
  }
}

function NothingSelected() {
  return (
    <section className="bg-bg flex flex-1 flex-col">
      <div className="drag h-[54px] shrink-0" />
      <div className="flex flex-1 flex-col items-center justify-center gap-3 pb-20 text-center">
        <MarkGlyph mark={{ color: "gray", shape: "blob" }} size={56} />
        <p className="text-fg-2 text-[13.5px]">
          Pick a conversation, or press ⌘N to add a bot.
        </p>
      </div>
    </section>
  );
}

export function App() {
  const ready = useStore((state) => state.ready);
  const onboarded = useStore((state) => state.settings.onboarded);
  const hasBots = useStore((state) => state.bots.length > 0);
  const panel = useStore((state) => state.panel);
  const computerBotId = useStore((state) => state.computerBotId);
  const conversation = useSelectedConversation();

  useEffect(() => {
    void actions.init();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey) {
        return;
      }
      const shortcuts: Record<string, () => void> = {
        n: () => actions.openModal({ kind: "new-chat" }),
        f: () => actions.setSearching(true),
        ",": () => actions.openModal({ kind: "settings" }),
      };
      const run = shortcuts[event.key.toLowerCase()];
      if (run) {
        event.preventDefault();
        run();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!ready) {
    return <div className="drag bg-bg h-full" />;
  }

  if (!(onboarded || hasBots)) {
    return (
      <>
        <Onboarding />
        <Modals />
        <DialogHost />
      </>
    );
  }

  return (
    <div className="flex h-full">
      <Sidebar />
      {conversation ? (
        <ConversationView conversation={conversation} key={conversation.id} />
      ) : (
        <NothingSelected />
      )}
      {conversation && panel === "details" && (
        <DetailsPanel conversation={conversation} />
      )}
      {panel === "computer" && computerBotId && (
        <ComputerPanel botId={computerBotId} key={computerBotId} />
      )}
      <Modals />
      <MenuHost />
      <DialogHost />
    </div>
  );
}
