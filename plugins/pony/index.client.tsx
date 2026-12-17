import { useCallback } from "react";
import { defineAttachmentSource } from "@getpaseo/plugin";
import type { PluginClientContribution, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { ponyRpc } from "./shared/rpc.js";
import { normalizeProjectKey } from "./shared/settings.js";
import { PonyMainScreen } from "./client/pony-screen.js";
import { PonySettingsScreen } from "./client/settings-screen.js";
import { PonyWorkspacePanel } from "./client/workspace-panel.js";

function PonySidebarEntry({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const handlePress = useCallback(() => {
    openScreen({ screenId: "pony" });
  }, [openScreen]);

  return (
    <SidebarRow
      icon="Bot"
      label="Pony"
      active={currentScreen?.screenId === "pony"}
      onPress={handlePress}
    />
  );
}

const contribute: PluginClientContribution = (client) => {
  const cleanups: Array<() => void | Promise<void>> = [];

  cleanups.push(
    client.addSidebarHeaderItem({
      id: "pony",
      title: "Pony",
      Component: PonySidebarEntry,
    }),
  );

  cleanups.push(
    client.addScreen({
      id: "pony",
      title: "Pony",
      Component: PonyMainScreen,
    }),
  );

  cleanups.push(
    client.addWorkspacePanel({
      id: "pony-memory",
      title: "Pony Memory",
      icon: "Brain",
      locations: ["workspace", "explorer"],
      minWidth: 320,
      Component: PonyWorkspacePanel,
    }),
  );

  cleanups.push(
    client.addSettingsScreen({
      id: "pony",
      title: "Pony",
      icon: "Bot",
      Component: PonySettingsScreen,
    }),
  );

  cleanups.push(
    client.addAttachmentSource(
      defineAttachmentSource({
        id: "memory",
        title: "Pony Memory",
        icon: "Brain",
        pickerTitle: "Attach Pony Shared Memory",
        searchPlaceholder: "Search global, project, or bot memory...",
        search: ponyRpc.memoryAttachmentSearch,
      }),
    ),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "remember",
      description: "Save a durable fact into Pony project shared memory",
      argumentHint: "<fact to remember>",
      context: "agent",
      onSubmit: async (ctx) => {
        const text = ctx.args.trim();
        if (!text) {
          ctx.openScreen({ screenId: "pony" });
          return;
        }
        const projectPath = normalizeProjectKey(
          ctx.workspace.projectRootPath ?? ctx.workspace.directory,
        );
        await ctx.rpc(ponyRpc.rememberMemory, {
          scopeKind: projectPath ? "project" : "global",
          scopeId: projectPath || "default",
          kind: "fact",
          text,
          source: "slash:/remember",
        });
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "recall",
      description: "Search Pony shared memory and open the Pony Memory hub",
      argumentHint: "[query]",
      context: "agent",
      onSubmit: async (ctx) => {
        ctx.openScreen({
          screenId: "pony",
          params: ctx.args.trim() ? { query: ctx.args.trim() } : {},
        });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-pony-hub",
      title: "Open Pony Bots & Shared Memory",
      icon: "Bot",
      keywords: ["pony", "bot", "memory", "automation", "orca"],
      context: "global",
      onSelect: (ctx) => {
        ctx.openScreen({ screenId: "pony" });
      },
    }),
  );

  return () => {
    for (const cleanup of cleanups) {
      void cleanup();
    }
  };
};

export default contribute;
