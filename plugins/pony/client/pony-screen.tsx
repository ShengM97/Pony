import { useCallback, useEffect, useState } from "react";
import { useRpc, useSubscription, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { BotRecord } from "../shared/contracts.js";
import { ponyEventsSubscription, ponyRpc } from "../shared/rpc.js";
import type { PonySettingsValues } from "../shared/settings.js";
import { PonyBotsTab } from "./bots-tab.js";
import { PonyMemoryTab } from "./memory-tab.js";
import { PonyProjectsTab } from "./projects-tab.js";
import { PonySettingsScreen } from "./settings-screen.js";
import { Chip, EMPTY_OBJECT, usePonyStyles } from "./theme-styles.js";
import { PonyWorkTab } from "./work-tab.js";

type MainTab = "bots" | "memory" | "work" | "projects" | "settings";

const TAB_TITLES: Record<MainTab, string> = {
  bots: "我的助理 & 团队库",
  memory: "共享记忆",
  work: "任务与定时",
  projects: "项目配置",
  settings: "Pony 设置",
};

function resolveInitialTab(params: PluginScreenProps["params"]): MainTab {
  if (params.query) return "memory";
  if (
    params.tab === "memory" ||
    params.tab === "work" ||
    params.tab === "projects" ||
    params.tab === "bots" ||
    params.tab === "settings"
  ) {
    return params.tab;
  }
  return "bots";
}

export function PonyMainScreen({ theme, host, layout, navigation, params }: PluginScreenProps) {
  const styles = usePonyStyles(theme);
  const toast = useToast();
  const getOverview = useRpc(ponyRpc.getOverview);
  const getSessionContext = useRpc(ponyRpc.getSessionContext);

  const [tab, setTab] = useState<MainTab>(() => resolveInitialTab(params));
  const [consumerMode, setConsumerMode] = useState(true);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [settings, setSettings] = useState<PonySettingsValues | null>(null);
  const [counts, setCounts] = useState({
    bots: 0,
    memories: 0,
    openItems: 0,
    enabledAutomations: 0,
  });
  const [bots, setBots] = useState<BotRecord[]>([]);

  const loadOverview = useCallback(async () => {
    try {
      const [ov, ctx] = await Promise.all([
        getOverview(EMPTY_OBJECT),
        getSessionContext(EMPTY_OBJECT).catch(() => null),
      ]);
      setSettings(ov.settings);
      setCounts(ov.counts);
      setBots(ov.bots);
      if (ctx) {
        setConsumerMode(ctx.consumerMode);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [getOverview, getSessionContext, toast]);

  useEffect(() => {
    setTab(resolveInitialTab(params));
  }, [params]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleRealtimeEvent = useCallback(() => {
    void loadOverview();
    setRefreshToken((n) => n + 1);
  }, [loadOverview]);

  useSubscription(ponyEventsSubscription, EMPTY_OBJECT, handleRealtimeEvent);

  if (loading) {
    return <Loading />;
  }

  return (
    <View style={styles.screen}>
      {consumerMode ? (
        <View style={styles.headerSlim}>
          <Text style={styles.titleBase}>{TAB_TITLES[tab]}</Text>
          <Text style={styles.mutedXs}>
            {counts.bots} 助理 · {counts.memories} 记忆 · {counts.openItems} 待办 ·{" "}
            {counts.enabledAutomations} 定时
          </Text>
        </View>
      ) : (
        <View style={styles.header}>
          <View style={styles.rowBetweenWrap}>
            <Text style={styles.titleLg}>Pony · {TAB_TITLES[tab]}</Text>
            <Text style={styles.mutedXs}>
              {counts.bots} Bots · {counts.memories} Memories · {counts.openItems} Items ·{" "}
              {counts.enabledAutomations} Automations
            </Text>
          </View>
          <View style={styles.segmentedTrack}>
            <Chip
              testID="pony-tab-bots"
              theme={theme}
              label="Bots"
              value="bots"
              active={tab === "bots"}
              onSelect={setTab}
            />
            <Chip
              testID="pony-tab-memory"
              theme={theme}
              label="Shared Memory"
              value="memory"
              active={tab === "memory"}
              onSelect={setTab}
            />
            <Chip
              testID="pony-tab-work"
              theme={theme}
              label="Items & Automations"
              value="work"
              active={tab === "work"}
              onSelect={setTab}
            />
            <Chip
              testID="pony-tab-projects"
              theme={theme}
              label="Projects"
              value="projects"
              active={tab === "projects"}
              onSelect={setTab}
            />
            <Chip
              testID="pony-tab-settings"
              theme={theme}
              label="Settings"
              value="settings"
              active={tab === "settings"}
              onSelect={setTab}
            />
          </View>
        </View>
      )}

      {tab === "settings" ? (
        <PonySettingsScreen theme={theme} host={host} layout={layout} navigation={navigation} />
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent}>
          {tab === "bots" && (
            <PonyBotsTab
              theme={theme}
              host={host}
              layout={layout}
              navigation={navigation}
              bots={bots}
              defaultProvider={settings?.defaultBotProvider ?? "claude"}
              onChanged={loadOverview}
            />
          )}
          {tab === "memory" && (
            <PonyMemoryTab
              theme={theme}
              bots={bots}
              initialQuery={params.query ?? ""}
              refreshToken={refreshToken}
              onChanged={loadOverview}
            />
          )}
          {tab === "work" && (
            <PonyWorkTab
              theme={theme}
              bots={bots}
              refreshToken={refreshToken}
              onChanged={loadOverview}
            />
          )}
          {tab === "projects" && settings && (
            <PonyProjectsTab theme={theme} settings={settings} onChanged={loadOverview} />
          )}
        </ScrollView>
      )}
    </View>
  );
}
