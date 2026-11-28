import { useEffect } from "react";
import { ComputerPanel } from "@/components/computer";
import { ConversationView } from "@/components/conversation";
import { DetailsPanel } from "@/components/details";
import { DialogHost } from "@/components/dialog";
import { FileViewer } from "@/components/file-viewer";
import { MarkGlyph } from "@/components/mark";
import { MenuHost } from "@/components/menu";
import { Slot } from "@/components/mod-ui";
import {
  addProject,
  CreateBotModal,
  NewChatModal,
} from "@/components/new-chat";
import { Onboarding } from "@/components/onboarding";
import { PackHost } from "@/components/pack-host";
import { SettingsModal, SkillModal } from "@/components/settings";
import { ShortcutsSheet } from "@/components/shortcuts";
import { Sidebar } from "@/components/sidebar";
import { Switcher } from "@/components/switcher";
import { on } from "@/lib/bridge";
import { actions, useSelectedConversation, useStore } from "@/lib/store";
import type { MenuCommand } from "@/shared/api";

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
    case "switcher":
      return <Switcher />;
    case "shortcuts":
      return <ShortcutsSheet />;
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
        <p className="text-fg-2 text-[13.5px] leading-relaxed">
          Pick a chat, or press ⌘K to go to any of them.
          <br />
          ⌘N adds a bot, ⌘/ shows every shortcut.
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
  const textSize = useStore((state) => state.settings.textSize);

  useEffect(() => {
    void actions.init();
  }, []);

  // Chat text and bubbles size themselves from this (see styles.css).
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--chat-scale",
      String(textSize)
    );
  }, [textSize]);

  useEffect(
    () =>
      on("menu", (event) => {
        if (event.command === "open-chat") {
          actions.openChatAt(event.index);
          return;
        }
        const commands: Record<MenuCommand, () => void> = {
          "new-chat": () => actions.openModal({ kind: "new-chat" }),
          "add-project": () => void addProject(),
          settings: () => actions.openModal({ kind: "settings" }),
          search: () => actions.setSearching(true),
          "previous-chat": () => actions.openChatBeside(-1),
          "next-chat": () => actions.openChatBeside(1),
          "mod-settings": () =>
            actions.openModal({ kind: "settings", tab: "mods" }),
          // Pressed again, ⌘K and ⌘/ close what they opened.
          "go-to": () =>
            actions.openModal(
              useStore.getState().modal?.kind === "switcher"
                ? null
                : { kind: "switcher" }
            ),
          shortcuts: () =>
            actions.openModal(
              useStore.getState().modal?.kind === "shortcuts"
                ? null
                : { kind: "shortcuts" }
            ),
          details: () => actions.toggleDetails(),
          computer: () => actions.toggleComputer(),
        };
        commands[event.command]();
      }),
    []
  );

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
      <Slot name="app.overlay" props={() => ({})} />
      <Modals />
      <PackHost />
      <MenuHost />
      <DialogHost />
    </div>
  );
}
