import { useCallback, useEffect, useMemo, useState } from "react";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { AgentChat, useToast } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import {
  BotPackageSnapshotSchema,
  type BotPackageSnapshot,
  type BotRecord,
  type TeamSharedBot,
} from "../shared/contracts.js";
import { ponyRpc } from "../shared/rpc.js";
import {
  ActionButton,
  Badge,
  Card,
  Chip,
  EMPTY_OBJECT,
  EmptyState,
  InputField,
  usePonyStyles,
} from "./theme-styles.js";

const PROVIDER_PRESETS = ["claude", "codex", "antigravity"] as const;

function TeamBotRow({
  theme,
  sharedBot,
  onInstall,
}: {
  theme: PluginScreenProps["theme"];
  sharedBot: TeamSharedBot;
  onInstall: (slug: string) => void;
}) {
  const styles = usePonyStyles(theme);
  const handleInstall = useCallback(() => {
    onInstall(sharedBot.slug);
  }, [onInstall, sharedBot.slug]);

  return (
    <View style={styles.dividerTopRow}>
      <View style={styles.flex1Gap2}>
        <View style={styles.rowWrap}>
          <Text style={styles.titleSm}>{sharedBot.name}</Text>
          <Badge theme={theme} label={sharedBot.provider} tone="accent" />
          <Text style={styles.mutedXs}>共享者: {sharedBot.publishedBy}</Text>
        </View>
        <Text style={styles.mutedXs}>{sharedBot.description}</Text>
      </View>
      <ActionButton
        testID={`pony-install-team-bot-${sharedBot.slug}`}
        theme={theme}
        label="添加到我的助理"
        variant="primary"
        onPress={handleInstall}
      />
    </View>
  );
}

export function PonyBotsTab({
  theme,
  host,
  layout,
  navigation,
  bots,
  defaultProvider,
  onChanged,
}: {
  theme: PluginScreenProps["theme"];
  host: PluginScreenProps["host"];
  layout: PluginScreenProps["layout"];
  navigation: PluginScreenProps["navigation"];
  bots: BotRecord[];
  defaultProvider: string;
  onChanged: () => Promise<void>;
}) {
  const styles = usePonyStyles(theme);
  const toast = useToast();

  const createBot = useRpc(ponyRpc.createBot);
  const getBotDetail = useRpc(ponyRpc.getBotDetail);
  const updateBotSoul = useRpc(ponyRpc.updateBotSoul);
  const ensureBotSession = useRpc(ponyRpc.ensureBotSession);
  const deleteBot = useRpc(ponyRpc.deleteBot);
  const exportBotPackage = useRpc(ponyRpc.exportBotPackage);
  const importBotPackage = useRpc(ponyRpc.importBotPackage);
  const listTeamBots = useRpc(ponyRpc.listTeamBots);
  const publishBotToTeam = useRpc(ponyRpc.publishBotToTeam);
  const installTeamBot = useRpc(ponyRpc.installTeamBot);

  const [teamId, setTeamId] = useState("default-team");
  const [teamBotsDir, setTeamBotsDir] = useState<string | null>(null);
  const [teamBots, setTeamBots] = useState<TeamSharedBot[]>([]);

  const loadTeamCatalog = useCallback(async () => {
    try {
      const res = await listTeamBots(EMPTY_OBJECT);
      setTeamId(res.teamId);
      setTeamBotsDir(res.teamBotsDir);
      setTeamBots(res.bots);
    } catch {
      // ignore if team dir not mounted
    }
  }, [listTeamBots]);

  useEffect(() => {
    void loadTeamCatalog();
  }, [loadTeamCatalog]);

  const [selectedBotId, setSelectedBotId] = useState<string | null>(bots[0]?.id ?? null);
  const [selectedBotSoul, setSelectedBotSoul] = useState("");
  const [selectedBotTopics, setSelectedBotTopics] = useState<string[]>([]);
  const [selectedBotJournals, setSelectedBotJournals] = useState<string[]>([]);
  const [activeBotChatAgentId, setActiveBotChatAgentId] = useState<string | null>(null);
  const [newBotName, setNewBotName] = useState("");
  const [newBotProvider, setNewBotProvider] = useState(defaultProvider || "claude");
  const [newBotProjectPath, setNewBotProjectPath] = useState("");
  const [newBotSoul, setNewBotSoul] = useState("");
  const [exportJson, setExportJson] = useState<string | null>(null);
  const [exportWarnings, setExportWarnings] = useState<string[]>([]);
  const [importJson, setImportJson] = useState("");
  const [showImportBox, setShowImportBox] = useState(false);

  useEffect(() => {
    if (bots.length === 0) {
      setSelectedBotId(null);
      return;
    }
    setSelectedBotId((prev) => (prev && bots.some((b) => b.id === prev) ? prev : bots[0]!.id));
  }, [bots]);

  useEffect(() => {
    if (!selectedBotId) {
      setSelectedBotSoul("");
      setSelectedBotTopics([]);
      setSelectedBotJournals([]);
      return;
    }
    void getBotDetail({ botId: selectedBotId })
      .then((detail) => {
        setSelectedBotSoul(detail.soulMarkdown);
        setSelectedBotTopics(detail.topics);
        setSelectedBotJournals(detail.journals);
        return undefined;
      })
      .catch(() => undefined);
  }, [getBotDetail, selectedBotId]);

  const selectedBot = bots.find((b) => b.id === selectedBotId) ?? null;

  const chatComposer = useMemo(
    () => ({
      controls: "all" as const,
      placeholder: `Message ${selectedBot?.name ?? "Bot"}...`,
    }),
    [selectedBot?.name],
  );

  const handleToggleImport = useCallback(() => {
    setShowImportBox((v) => !v);
  }, []);

  const handleSelectBot = useCallback((botId: string) => {
    setSelectedBotId(botId);
    setExportJson(null);
  }, []);

  const handleCreateBot = useCallback(() => {
    const name = newBotName.trim();
    if (!name) return;
    void createBot({
      name,
      provider: newBotProvider.trim() || "claude",
      projectPath: newBotProjectPath.trim() || null,
      soulMarkdown: newBotSoul.trim() || undefined,
      openChatSession: false,
    })
      .then((res) => {
        setNewBotName("");
        setNewBotSoul("");
        setSelectedBotId(res.bot.id);
        toast.show(`Created bot "${res.bot.name}"`, { variant: "success" });
        return onChanged();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [createBot, newBotName, newBotProjectPath, newBotProvider, newBotSoul, onChanged, toast]);

  const handleSaveSoul = useCallback(() => {
    if (!selectedBotId) return;
    void updateBotSoul({ botId: selectedBotId, soulMarkdown: selectedBotSoul })
      .then(() => {
        toast.show("Saved SOUL.md", { variant: "success" });
        return onChanged();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [onChanged, selectedBotId, selectedBotSoul, toast, updateBotSoul]);

  const handleOpenBotChat = useCallback(() => {
    if (!selectedBot) return;
    void ensureBotSession({ botId: selectedBot.id })
      .then((res) => {
        setActiveBotChatAgentId(res.agentId);
        toast.show(`Bot session ready (${res.agentId})`, { variant: "success" });
        return onChanged();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [ensureBotSession, onChanged, selectedBot, toast]);

  const handleOpenFullTab = useCallback(() => {
    if (!selectedBot?.agentId || !navigation) return;
    navigation.openAgent({ agentId: selectedBot.agentId, serverId: host.id });
  }, [host.id, navigation, selectedBot?.agentId]);

  const handleExportBot = useCallback(() => {
    if (!selectedBot) return;
    void exportBotPackage({ botId: selectedBot.id })
      .then((res) => {
        setExportJson(JSON.stringify(res.snapshot, null, 2));
        setExportWarnings(res.warnings);
        toast.show("Exported sanitized Bot Package Snapshot", { variant: "success" });
        return undefined;
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [exportBotPackage, selectedBot, toast]);

  const handleDeleteBot = useCallback(() => {
    if (!selectedBot) return;
    void deleteBot({ botId: selectedBot.id, deleteFiles: false })
      .then(() => {
        setActiveBotChatAgentId(null);
        toast.show("Deleted bot record (files kept in ~/.pony/bots)", { variant: "info" });
        return onChanged();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [deleteBot, onChanged, selectedBot, toast]);

  const handlePublishToTeam = useCallback(() => {
    if (!selectedBot) return;
    void publishBotToTeam({ botId: selectedBot.id })
      .then((res) => {
        toast.show(`已共享「${res.published.name}」到团队助理库（敏感凭据已自动脱敏）`, {
          variant: "success",
        });
        return loadTeamCatalog();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [loadTeamCatalog, publishBotToTeam, selectedBot, toast]);

  const handleInstallTeamBot = useCallback(
    (slug: string) => {
      void installTeamBot({ slug })
        .then((res) => {
          setSelectedBotId(res.bot.id);
          toast.show(
            `已安装团队助理「${res.bot.name}」（${res.importedAutomations} 条定时任务默认暂停）`,
            { variant: "success" },
          );
          return onChanged();
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [installTeamBot, onChanged, toast],
  );

  const handleImportBot = useCallback(() => {
    try {
      const parsed: BotPackageSnapshot = BotPackageSnapshotSchema.parse(JSON.parse(importJson));
      void importBotPackage({ snapshot: parsed })
        .then((res) => {
          setImportJson("");
          setShowImportBox(false);
          setSelectedBotId(res.bot.id);
          toast.show(
            `Imported "${res.bot.name}" (${res.importedAutomations} paused automation(s))`,
            { variant: "success" },
          );
          return onChanged();
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Invalid Bot Package JSON");
    }
  }, [importBotPackage, importJson, onChanged, toast]);

  return (
    <View style={styles.sectionGap}>
      <Card theme={theme}>
        <View style={styles.rowBetween}>
          <Text style={styles.titleBase}>Create Autonomous Bot</Text>
          <ActionButton
            theme={theme}
            label={showImportBox ? "Hide Import" : "Import Package"}
            onPress={handleToggleImport}
          />
        </View>

        {showImportBox && (
          <View style={styles.subBox}>
            <Text style={styles.labelXs}>
              Paste BotPackageSnapshot JSON (automations import paused for safety)
            </Text>
            <InputField
              theme={theme}
              value={importJson}
              onChangeText={setImportJson}
              placeholder='{"formatVersion":1, ...}'
              multiline
              heightPreset={80}
            />
            <ActionButton
              theme={theme}
              label="Import Bot Snapshot"
              variant="primary"
              disabled={!importJson.trim()}
              onPress={handleImportBot}
            />
          </View>
        )}

        <View style={layout.compact ? styles.rowColumn : styles.row}>
          <InputField
            testID="pony-bot-name-input"
            theme={theme}
            flex
            value={newBotName}
            onChangeText={setNewBotName}
            placeholder="Bot name (e.g. Release Captain, QA Sentinel)"
          />
          <InputField
            theme={theme}
            flex
            value={newBotProjectPath}
            onChangeText={setNewBotProjectPath}
            placeholder="Optional default project path (/path/to/repo)"
          />
        </View>
        <View style={styles.rowWrap}>
          <Text style={styles.mutedXs}>Provider:</Text>
          {PROVIDER_PRESETS.map((p) => (
            <Chip
              key={p}
              theme={theme}
              label={p}
              value={p}
              active={newBotProvider === p}
              onSelect={setNewBotProvider}
            />
          ))}
          <InputField
            theme={theme}
            minWidth130
            value={newBotProvider}
            onChangeText={setNewBotProvider}
            placeholder="provider/model"
          />
        </View>
        <InputField
          theme={theme}
          value={newBotSoul}
          onChangeText={setNewBotSoul}
          placeholder="Optional initial SOUL.md instructions (role, boundaries, Never rules)..."
          multiline
          heightPreset={64}
        />
        <ActionButton
          testID="pony-create-bot-btn"
          theme={theme}
          label="Create Bot"
          variant="primary"
          disabled={!newBotName.trim()}
          onPress={handleCreateBot}
        />
      </Card>

      {bots.length === 0 ? (
        <EmptyState
          theme={theme}
          message="No bots yet. Create your first autonomous Pony Bot above."
        />
      ) : (
        <View style={styles.listGap}>
          <View style={styles.rowWrapGap8}>
            {bots.map((bot) => (
              <Chip
                key={bot.id}
                theme={theme}
                label={`${bot.name} (${bot.provider})`}
                value={bot.id}
                active={selectedBotId === bot.id}
                onSelect={handleSelectBot}
              />
            ))}
          </View>

          {selectedBot && (
            <Card theme={theme}>
              <View style={styles.rowBetweenWrap}>
                <View>
                  <Text style={styles.titleLg}>{selectedBot.name}</Text>
                  <Text style={styles.mutedXs}>
                    Home: {selectedBot.homePath} · Provider: {selectedBot.provider}
                    {selectedBot.projectPath ? ` · Project: ${selectedBot.projectPath}` : ""}
                  </Text>
                </View>
                <View style={styles.rowWrap}>
                  <ActionButton
                    theme={theme}
                    label="Launch / Open Bot Chat"
                    variant="primary"
                    onPress={handleOpenBotChat}
                  />
                  {selectedBot.agentId && navigation && (
                    <ActionButton theme={theme} label="Open Full Tab" onPress={handleOpenFullTab} />
                  )}
                  <ActionButton theme={theme} label="Export Safe Copy" onPress={handleExportBot} />
                  {teamBotsDir && (
                    <ActionButton
                      testID="pony-publish-team-bot-btn"
                      theme={theme}
                      label="共享给团队"
                      onPress={handlePublishToTeam}
                    />
                  )}
                  <ActionButton
                    theme={theme}
                    label="Delete Bot"
                    variant="danger"
                    onPress={handleDeleteBot}
                  />
                </View>
              </View>

              <View style={styles.rowWrap}>
                <Badge theme={theme} label={`Host: ${selectedBot.host.kind}`} />
                <Badge theme={theme} label={`Share: ${selectedBot.teamSharePolicy.visibility}`} />
                <Badge theme={theme} label={`Topics: ${selectedBotTopics.length}`} />
                <Badge theme={theme} label={`Journals: ${selectedBotJournals.length}`} />
              </View>

              <Text style={styles.labelSm}>
                SOUL.md (User/Bot-owned, never clobbered by host sync)
              </Text>
              <InputField
                theme={theme}
                value={selectedBotSoul}
                onChangeText={setSelectedBotSoul}
                multiline
                heightPreset={130}
              />
              <ActionButton
                theme={theme}
                label="Save SOUL.md"
                variant="primary"
                onPress={handleSaveSoul}
              />

              {exportJson && (
                <View style={styles.subBox}>
                  <Text style={styles.labelSm}>Sanitized Bot Package Snapshot</Text>
                  {exportWarnings.map((w) => (
                    <Text key={w} style={styles.warnXs}>
                      Warning: {w}
                    </Text>
                  ))}
                  <InputField
                    theme={theme}
                    value={exportJson}
                    editable={false}
                    multiline
                    heightPreset={110}
                  />
                </View>
              )}

              {activeBotChatAgentId && selectedBot.agentId === activeBotChatAgentId && (
                <View style={styles.chatBox}>
                  <AgentChat
                    agentId={activeBotChatAgentId}
                    hostId={host.id}
                    composer={chatComposer}
                  />
                </View>
              )}
            </Card>
          )}
        </View>
      )}

      <TeamCatalogCard
        theme={theme}
        teamId={teamId}
        teamBotsDir={teamBotsDir}
        teamBots={teamBots}
        onInstall={handleInstallTeamBot}
      />
    </View>
  );
}

function TeamCatalogCard({
  theme,
  teamId,
  teamBotsDir,
  teamBots,
  onInstall,
}: {
  theme: PluginScreenProps["theme"];
  teamId: string;
  teamBotsDir: string | null;
  teamBots: TeamSharedBot[];
  onInstall: (slug: string) => void;
}) {
  const styles = usePonyStyles(theme);

  let catalogBody = (
    <>
      {teamBots.map((shared) => (
        <TeamBotRow key={shared.slug} theme={theme} sharedBot={shared} onInstall={onInstall} />
      ))}
    </>
  );

  if (!teamBotsDir) {
    catalogBody = (
      <Text style={styles.mutedXs}>
        当前未挂载共享团队目录（配置 PONY_TEAM_DATA_DIR
        或在多租户网关登录后自动启用团队共享助理与记忆）。
      </Text>
    );
  } else if (teamBots.length === 0) {
    catalogBody = (
      <Text style={styles.mutedXs}>
        团队库暂无共享助理。你可以选中任意个人助理，点击「共享给团队」发布给所有团队成员。
      </Text>
    );
  }

  return (
    <Card theme={theme}>
      <View style={styles.rowBetween}>
        <Text style={styles.titleBase}>团队共享助理库 ({teamBots.length})</Text>
        <Badge theme={theme} label={`团队: ${teamId}`} tone="accent" />
      </View>
      {catalogBody}
    </Card>
  );
}
