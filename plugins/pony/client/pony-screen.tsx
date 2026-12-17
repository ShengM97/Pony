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
import { Badge, Chip, EMPTY_OBJECT, usePonyStyles } from "./theme-styles.js";
import { PonyWorkTab } from "./work-tab.js";

type MainTab = "bots" | "memory" | "work" | "projects" | "settings";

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

  const [tab, setTab] = useState<MainTab>(() => resolveInitialTab(params));
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [dataDir, setDataDir] = useState("");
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
      const ov = await getOverview(EMPTY_OBJECT);
      setDataDir(ov.dataDirectory);
      setSettings(ov.settings);
      setCounts(ov.counts);
      setBots(ov.bots);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [getOverview, toast]);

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
      <View style={styles.header}>
        <View style={styles.rowBetweenWrap}>
          <View>
            <Text style={styles.titleXl}>Pony · Bots & Shared Memory</Text>
            <Text style={styles.mutedXs}>
              Host: {host.label} · Data: {dataDir || "~/.pony"}
            </Text>
          </View>
          <View style={styles.rowWrap}>
            <Badge theme={theme} label={`${counts.bots} Bots`} tone="accent" />
            <Badge theme={theme} label={`${counts.memories} Memories`} />
            <Badge theme={theme} label={`${counts.openItems} Open Items`} />
            <Badge theme={theme} label={`${counts.enabledAutomations} Automations`} />
          </View>
        </View>

        <View style={styles.rowWrapGap8}>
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
