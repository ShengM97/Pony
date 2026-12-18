import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { defineAttachmentSource } from "@getpaseo/plugin";
import {
  openExternalUrl,
  type PluginClientContext,
  type PluginClientContribution,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import type { PonyUserContext } from "./shared/contracts.js";
import { ponyRpc } from "./shared/rpc.js";
import { normalizeProjectKey } from "./shared/settings.js";
import { PonyAssistantScreen } from "./client/assistant-screen.js";
import { createPonyConsumerSidebar } from "./client/consumer-sidebar.js";
import { PonyMainScreen } from "./client/pony-screen.js";
import { PonySettingsScreen } from "./client/settings-screen.js";
import { EMPTY_OBJECT } from "./client/theme-styles.js";
import { PonyWorkspacePanel } from "./client/workspace-panel.js";

function navigatePageUrl(url: string) {
  const loc = (globalThis as { location?: { assign?: (u: string) => void } }).location;
  if (typeof loc?.assign === "function") {
    loc.assign(url);
    return;
  }
  void openExternalUrl(url);
}

function createPonyHeaderNav(client: PluginClientContext) {
  const subscribe = (listener: () => void) => client.sidebarView.subscribe(listener);
  const getSnapshot = () => client.sidebarView.isActive("pony-consumer");

  return function PonySidebarHeaderNav({ currentScreen, openScreen }: PluginSidebarItemProps) {
    const isConsumer = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const activeTab = currentScreen?.params?.tab ?? "bots";

    const openChat = useCallback(() => {
      openScreen({ screenId: "pony-chat" });
    }, [openScreen]);

    const openBots = useCallback(() => {
      openScreen({ screenId: "pony", params: { tab: "bots" } });
    }, [openScreen]);

    const openMemory = useCallback(() => {
      openScreen({ screenId: "pony", params: { tab: "memory" } });
    }, [openScreen]);

    const openWork = useCallback(() => {
      openScreen({ screenId: "pony", params: { tab: "work" } });
    }, [openScreen]);

    if (!isConsumer) {
      return (
        <SidebarRow
          icon="Bot"
          label="Pony"
          active={currentScreen?.screenId === "pony-chat" || currentScreen?.screenId === "pony"}
          onPress={openChat}
        />
      );
    }

    return (
      <>
        <SidebarRow
          id="chat"
          icon="MessageSquare"
          label="主聊天"
          active={currentScreen?.screenId === "pony-chat"}
          onPress={openChat}
        />
        <SidebarRow
          id="bots"
          icon="Bot"
          label="我的助理"
          active={currentScreen?.screenId === "pony" && activeTab === "bots"}
          onPress={openBots}
        />
        <SidebarRow
          id="memory"
          icon="Brain"
          label="共享记忆"
          active={currentScreen?.screenId === "pony" && activeTab === "memory"}
          onPress={openMemory}
        />
        <SidebarRow
          id="work"
          icon="Clock"
          label="任务与定时"
          active={currentScreen?.screenId === "pony" && activeTab === "work"}
          onPress={openWork}
        />
      </>
    );
  };
}

function createPonyFooterNav(client: PluginClientContext) {
  const subscribe = (listener: () => void) => client.sidebarView.subscribe(listener);
  const getSnapshot = () => client.sidebarView.isActive("pony-consumer");

  return function PonySidebarFooterNav({ openScreen }: PluginSidebarItemProps) {
    const isConsumer = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const [user, setUser] = useState<PonyUserContext | null>(null);

    useEffect(() => {
      void client
        .rpc(ponyRpc.getSessionContext, EMPTY_OBJECT)
        .then((ctx) => {
          setUser(ctx.user);
          return undefined;
        })
        .catch(() => undefined);
    }, []);

    const handleSwitchDeveloper = useCallback(() => {
      void client.sidebarView.selectDefault();
    }, []);

    const handleSwitchConsumer = useCallback(() => {
      void client.sidebarView.select("pony-consumer").catch(() => undefined);
      openScreen({ screenId: "pony-chat" });
    }, [openScreen]);

    const handleOpenAccount = useCallback(() => {
      if (user?.accountUrl) navigatePageUrl(user.accountUrl);
    }, [user?.accountUrl]);

    const handleLogout = useCallback(() => {
      if (user?.logoutUrl) navigatePageUrl(user.logoutUrl);
    }, [user?.logoutUrl]);

    return (
      <>
        {isConsumer ? (
          <SidebarRow
            id="dev-mode"
            icon="Code2"
            label="开发者视图"
            onPress={handleSwitchDeveloper}
          />
        ) : (
          <SidebarRow
            id="consumer-mode"
            icon="Sparkles"
            label="返回简洁模式"
            onPress={handleSwitchConsumer}
          />
        )}
        {user?.authenticated && user.accountUrl && (
          <SidebarRow id="account" icon="KeyRound" label="账号与绑定" onPress={handleOpenAccount} />
        )}
        {user?.authenticated && user.logoutUrl && (
          <SidebarRow id="logout" icon="LogOut" label="退出登录" onPress={handleLogout} />
        )}
      </>
    );
  };
}

const contribute: PluginClientContribution = (client) => {
  const cleanups: Array<() => void | Promise<void>> = [];

  cleanups.push(
    client.addSidebarHeaderItem({
      id: "pony",
      title: "Pony",
      Component: createPonyHeaderNav(client),
    }),
  );

  cleanups.push(
    client.addSidebarFooterItem({
      id: "pony-controls",
      title: "Pony 视图与账号",
      Component: createPonyFooterNav(client),
    }),
  );

  cleanups.push(
    client.addSidebarView({
      id: "pony-consumer",
      title: "Pony 助理",
      description: "面向大众的简洁聊天、助理与记忆库侧边栏",
      Component: createPonyConsumerSidebar(client),
    }),
  );

  cleanups.push(
    client.addScreen({
      id: "pony-chat",
      title: "Pony 主聊天",
      Component: PonyAssistantScreen,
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
      description: "Save a durable fact into Pony shared memory",
      argumentHint: "<fact to remember>",
      context: "agent",
      onSubmit: async (ctx) => {
        const text = ctx.args.trim();
        if (!text) {
          ctx.openScreen({ screenId: "pony", params: { tab: "memory" } });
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
          params: ctx.args.trim() ? { tab: "memory", query: ctx.args.trim() } : { tab: "memory" },
        });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-pony-chat",
      title: "Open Pony Main Assistant Chat",
      icon: "MessageSquare",
      keywords: ["pony", "chat", "assistant", "主聊天"],
      context: "global",
      onSelect: (ctx) => {
        ctx.openScreen({ screenId: "pony-chat" });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "switch-pony-consumer-mode",
      title: "返回 Pony 简洁模式",
      icon: "Sparkles",
      keywords: ["pony", "consumer", "simple", "简洁", "返回"],
      context: "global",
      onSelect: (ctx) => {
        void client.sidebarView.select("pony-consumer").catch(() => undefined);
        ctx.openScreen({ screenId: "pony-chat" });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-pony-hub",
      title: "Open Pony Bots & Shared Memory",
      icon: "Bot",
      keywords: ["pony", "bot", "memory", "automation", "team"],
      context: "global",
      onSelect: (ctx) => {
        ctx.openScreen({ screenId: "pony" });
      },
    }),
  );

  // In Consumer Mode, automatically switch to Pony's clean non-IDE sidebar and open Main Chat
  let disposed = false;
  void client
    .rpc(ponyRpc.getSessionContext, EMPTY_OBJECT)
    .then((ctx) => {
      if (disposed || !ctx.consumerMode) return undefined;
      void client.sidebarView.select("pony-consumer").catch(() => undefined);
      client.openScreen({ screenId: "pony-chat" });
      return undefined;
    })
    .catch(() => undefined);

  return () => {
    disposed = true;
    for (const cleanup of cleanups) {
      void cleanup();
    }
  };
};

export default contribute;
