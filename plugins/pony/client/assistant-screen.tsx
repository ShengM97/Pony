import { useCallback, useEffect, useState } from "react";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  AgentChat,
  Icon,
  Loading,
  ProviderIcon,
  ScrollView,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { Pressable, type PressableStateCallbackType, Text, View } from "react-native";
import type { MainAssistantEngine } from "../shared/contracts.js";
import { ponyRpc } from "../shared/rpc.js";
import { ActionButton, Card, EMPTY_OBJECT, usePonyStyles } from "./theme-styles.js";

const ENGINE_OPTIONS: readonly { id: MainAssistantEngine; label: string }[] = [
  { id: "claude", label: "Claude" },
  { id: "antigravity", label: "Antigravity" },
  { id: "codex", label: "Codex" },
];

const CONSUMER_COMPOSER = {
  controls: "none" as const,
  placeholder: "和我说任何事：帮我装个工具、记一件事、建个定时助理...",
};

function EngineSegmentButton({
  option,
  active,
  styles,
  onSelect,
}: {
  option: { id: MainAssistantEngine; label: string };
  active: boolean;
  styles: ReturnType<typeof usePonyStyles>;
  onSelect: (engine: MainAssistantEngine) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(option.id);
  }, [onSelect, option.id]);

  return (
    <Pressable
      testID={`pony-engine-${option.id}`}
      accessibilityRole="button"
      onPress={handlePress}
      style={active ? styles.segmentedItemActive : styles.segmentedItem}
    >
      <ProviderIcon provider={option.id} size={14} />
      <Text style={active ? styles.chipTextActive : styles.chipTextInactive}>{option.label}</Text>
    </Pressable>
  );
}

export function PonyAssistantScreen({ theme, host, openScreen }: PluginScreenProps) {
  const styles = usePonyStyles(theme);
  const toast = useToast();

  const getSessionContext = useRpc(ponyRpc.getSessionContext);
  const ensureMainAssistant = useRpc(ponyRpc.ensureMainAssistant);
  const setMainAssistantEngine = useRpc(ponyRpc.setMainAssistantEngine);

  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [engine, setEngine] = useState<MainAssistantEngine>("claude");
  const [agentId, setAgentId] = useState<string | null>(null);
  const [initError, setInitError] = useState<string | null>(null);

  const bootstrap = useCallback(
    async (opts?: { engine?: MainAssistantEngine; resetSession?: boolean }) => {
      setInitError(null);
      try {
        const ctx = await getSessionContext(EMPTY_OBJECT);
        const chosen = opts?.engine ?? ctx.mainAssistantEngine;
        setEngine(chosen);
        const ready = await ensureMainAssistant({
          engine: chosen,
          resetSession: opts?.resetSession ?? false,
        });
        setAgentId(ready.agentId);
        setEngine(ready.engine);
      } catch (err) {
        setInitError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setSwitching(false);
      }
    },
    [ensureMainAssistant, getSessionContext],
  );

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleSelectEngine = useCallback(
    (nextEngine: MainAssistantEngine) => {
      if (nextEngine === engine && agentId) return;
      setSwitching(true);
      setEngine(nextEngine);
      void setMainAssistantEngine({ engine: nextEngine })
        .then(() => bootstrap({ engine: nextEngine, resetSession: true }))
        .then(() => {
          toast.show(`已切换引擎至 ${nextEngine}（记忆自动共享）`, { variant: "success" });
          return undefined;
        })
        .catch((err: unknown) => {
          setSwitching(false);
          setInitError(err instanceof Error ? err.message : String(err));
        });
    },
    [agentId, bootstrap, engine, setMainAssistantEngine, toast],
  );

  const handleNewChat = useCallback(() => {
    setSwitching(true);
    void bootstrap({ engine, resetSession: true });
  }, [bootstrap, engine]);

  const handleRetry = useCallback(() => {
    setSwitching(true);
    void bootstrap({ engine, resetSession: false });
  }, [bootstrap, engine]);

  const handleOpenSettings = useCallback(() => {
    openScreen({ screenId: "pony", params: { tab: "settings" } });
  }, [openScreen]);

  const resolveGhostStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      styles.ghostBtn,
      pressed ? styles.ghostBtnPressed : null,
      switching ? styles.btnDisabled : null,
    ],
    [styles.btnDisabled, styles.ghostBtn, styles.ghostBtnPressed, switching],
  );

  if (loading) {
    return <Loading />;
  }

  let bodyContent = <Loading />;
  if (initError) {
    bodyContent = (
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <Card theme={theme}>
          <Text style={styles.titleBase}>主助理引擎暂未就绪</Text>
          <Text style={styles.mutedSm}>{initError}</Text>
          <Text style={styles.mutedXs}>
            你可以切换上方其他引擎（Claude / Antigravity / Codex），或在「设置」中配置 API 密钥 /
            完成对应账号登录后点击重试。
          </Text>
          <View style={styles.rowWrap}>
            <ActionButton
              theme={theme}
              label="重试启动"
              variant="primary"
              disabled={switching}
              onPress={handleRetry}
            />
            <ActionButton theme={theme} label="打开设置" onPress={handleOpenSettings} />
          </View>
        </Card>
      </ScrollView>
    );
  } else if (agentId) {
    bodyContent = (
      <View style={styles.chatFill}>
        <AgentChat
          testID="pony-main-assistant-chat"
          agentId={agentId}
          hostId={host.id}
          composer={CONSUMER_COMPOSER}
        />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <View style={styles.headerSlim}>
        <View style={styles.segmentedTrack}>
          {ENGINE_OPTIONS.map((opt) => (
            <EngineSegmentButton
              key={opt.id}
              option={opt}
              active={engine === opt.id}
              styles={styles}
              onSelect={handleSelectEngine}
            />
          ))}
        </View>

        <Pressable
          testID="pony-new-chat"
          accessibilityRole="button"
          disabled={switching}
          onPress={handleNewChat}
          style={resolveGhostStyle}
        >
          <Icon name="SquarePen" size={14} color={theme.colors.foregroundMuted} />
          <Text style={styles.mutedSm}>新对话</Text>
        </Pressable>
      </View>

      {bodyContent}
    </View>
  );
}
