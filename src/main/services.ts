import type { Approvals } from "@/agent/approvals";
import type { Engines } from "@/agent/engines";
import type { Chat } from "@/chat";
import type { Screens } from "@/computer/screens";
import type { Terminal } from "@/computer/terminal";
import type { Workspace } from "@/computer/workspace";
import type { Connectors } from "@/connectors";
import type { Mods } from "@/mods/runtime";
import type { Profile } from "@/profile";
import type { Projects } from "@/projects";
import type { Events } from "@/shared/api";
import type { Bot } from "@/shared/types";
import type { Store } from "@/store";

export type Emit = <K extends keyof Events>(
  event: K,
  payload: Events[K]
) => void;

/** The long-lived pieces of the main process, handed to whatever needs them. */
export type Services = {
  store: Store;
  chat: Chat;
  emit: Emit;
  workspace: Workspace;
  screens: Screens;
  terminal: Terminal;
  connectors: Connectors;
  approvals: Approvals;
  /** Mods from the home folder, and theme.css. */
  mods: Mods;
  /** Where bots think: the AI gateway, or a Claude, ChatGPT or GitHub Copilot subscription. */
  engines: Engines;
  /** Re-reads routines and reschedules them. */
  syncRoutines: () => void;
  /** The folder a bot works in: its task worktree, its project's repo, or the shared computer. */
  workspaceFor: (bot: Bot) => Workspace;
  projects: Projects;
  /** Your photo: your own picture or GIF, or your GitHub photo. */
  profile: Profile;
};
