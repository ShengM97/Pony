import { useCallback, useEffect, useState } from "react";
import type { PluginProjectSnapshot, PluginTheme } from "@getpaseo/plugin";
import {
  useProject,
  useProjects,
  useRpc,
  useSettings,
  useSubscription,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
  type ProjectIconProps,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type {
  MainAssistantEngine,
  PonyRealtimeEvent,
  RepoSyncStrategy,
} from "../shared/contracts.js";
import { ponyEventsSubscription, ponyRpc } from "../shared/rpc.js";
import {
  isProjectMemoryEnabled,
  normalizeProjectKey,
  ponySettingsDefinition,
  resolveProjectSyncStrategy,
  type PonySettingsValues,
} from "../shared/settings.js";
import { ActionButton, EMPTY_OBJECT, InputField, usePonyStyles } from "./theme-styles.js";

const ENGINE_OPTIONS: readonly { label: string; value: MainAssistantEngine }[] = [
  { label: "Claude Code (claude)", value: "claude" },
  { label: "Antigravity (agy)", value: "antigravity" },
  { label: "OpenAI Codex (codex)", value: "codex" },
];

const SYNC_OPTIONS: readonly { label: string; value: RepoSyncStrategy }[] = [
  { label: "Reference (@.pony/memory.md, non-destructive)", value: "reference" },
  { label: "Merge (append reference, backup to .pony/)", value: "merge" },
  { label: "Separate (leave repo AGENTS.md untouched)", value: "separate" },
];

function ProjectOverrideSettingsRow({
  projectRef,
  theme,
  effectiveSettings,
  onToggle,
  onChangeStrategy,
}: {
  projectRef: ProjectIconProps["project"];
  theme: PluginTheme;
  effectiveSettings: PonySettingsValues;
  onToggle: (projectPath: string, enabled: boolean) => void;
  onChangeStrategy: (projectPath: string, strategy: RepoSyncStrategy) => void;
}) {
  const styles = usePonyStyles(theme);
  const snapshot: PluginProjectSnapshot | null = useProject(projectRef);

  const handleToggle = useCallback(
    (next: boolean) => {
      if (snapshot) onToggle(snapshot.rootPath, next);
    },
    [onToggle, snapshot],
  );
  const handleStrategy = useCallback(
    (next: RepoSyncStrategy) => {
      if (snapshot) onChangeStrategy(snapshot.rootPath, next);
    },
    [onChangeStrategy, snapshot],
  );

  if (!snapshot) return null;

  const enabled = isProjectMemoryEnabled(effectiveSettings, snapshot.rootPath);
  const strategy = resolveProjectSyncStrategy(effectiveSettings, snapshot.rootPath);

  return (
    <View style={styles.smallGap}>
      <SettingsSwitch
        label={snapshot.displayName}
        hint={snapshot.rootPath}
        value={enabled}
        onValueChange={handleToggle}
      />
      <SettingsSelect
        label={`${snapshot.displayName} · Repo Sync`}
        value={strategy}
        options={SYNC_OPTIONS}
        onValueChange={handleStrategy}
      />
    </View>
  );
}

function SavedOverrideRow({
  projectPath,
  enabled,
  strategyLabel,
  onToggle,
}: {
  projectPath: string;
  enabled: boolean;
  strategyLabel: string;
  onToggle: (projectPath: string, enabled: boolean) => void;
}) {
  const handleToggle = useCallback(
    (next: boolean) => {
      onToggle(projectPath, next);
    },
    [onToggle, projectPath],
  );
  return (
    <SettingsSwitch
      label={projectPath}
      hint={`Repo sync: ${strategyLabel}`}
      value={enabled}
      onValueChange={handleToggle}
    />
  );
}

export function PonySettingsScreen({ theme }: PluginSurfaceProps) {
  const styles = usePonyStyles(theme);
  const toast = useToast();
  const settings = useSettings(ponySettingsDefinition);
  const projectRefs = useProjects();

  const getOverview = useRpc(ponyRpc.getOverview);
  const setProjectOverride = useRpc(ponyRpc.setProjectMemoryOverride);
  const setMainEngineRpc = useRpc(ponyRpc.setMainAssistantEngine);

  const [effectiveSettings, setEffectiveSettings] = useState<PonySettingsValues | null>(null);
  const [customProjectPath, setCustomProjectPath] = useState("");
  const [dataDirDraft, setDataDirDraft] = useState("");
  const [teamPathDraft, setTeamPathDraft] = useState("");
  const [providerDraft, setProviderDraft] = useState("");

  const refreshOverview = useCallback(async () => {
    try {
      const overview = await getOverview(EMPTY_OBJECT);
      setEffectiveSettings(overview.settings);
    } catch {
      // ignore initial offline error
    }
  }, [getOverview]);

  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  const handleEvent = useCallback(
    (event: PonyRealtimeEvent) => {
      if (event.kind === "settings") {
        void refreshOverview();
      }
    },
    [refreshOverview],
  );
  useSubscription(ponyEventsSubscription, EMPTY_OBJECT, handleEvent);

  useEffect(() => {
    if (settings.status === "ready") {
      setDataDirDraft(settings.values.dataDirectory);
      setTeamPathDraft(settings.values.teamSharedMemoryPath);
      setProviderDraft(settings.values.defaultBotProvider);
    }
  }, [settings]);

  const updateSettings = useCallback(
    async (patch: Partial<PonySettingsValues>) => {
      if (settings.status !== "ready") return;
      const ok = await settings.save({ ...settings.values, ...patch }, settings.revision);
      if (ok) {
        toast.show("Pony settings saved", { variant: "success" });
        void refreshOverview();
      } else {
        toast.error(settings.saveError ?? "Failed to save Pony settings");
      }
    },
    [refreshOverview, settings, toast],
  );

  const handleToggleProject = useCallback(
    (projectPath: string, enabled: boolean) => {
      void setProjectOverride({ projectPath, enabled })
        .then(() => {
          toast.show(`${enabled ? "Enabled" : "Disabled"} memory for ${projectPath}`, {
            variant: "success",
          });
          return refreshOverview();
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error ? error.message : String(error));
        });
    },
    [refreshOverview, setProjectOverride, toast],
  );

  const handleProjectStrategy = useCallback(
    (projectPath: string, repoSyncStrategy: RepoSyncStrategy) => {
      const currentEnabled = effectiveSettings
        ? isProjectMemoryEnabled(effectiveSettings, projectPath)
        : true;
      void setProjectOverride({ projectPath, enabled: currentEnabled, repoSyncStrategy })
        .then(() => {
          toast.show(`Updated repo sync strategy for ${projectPath}`, { variant: "success" });
          return refreshOverview();
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error ? error.message : String(error));
        });
    },
    [effectiveSettings, refreshOverview, setProjectOverride, toast],
  );

  const handleMainEngineChange = useCallback(
    (next: MainAssistantEngine) => {
      void updateSettings({ mainAssistantEngine: next, defaultBotProvider: next });
      void setMainEngineRpc({ engine: next }).catch(() => undefined);
    },
    [setMainEngineRpc, updateSettings],
  );
  const handleToggleConsumerMode = useCallback(
    (next: boolean) => {
      void updateSettings({ consumerModeEnabled: next });
    },
    [updateSettings],
  );
  const handleReset = useCallback(() => {
    void settings.reset();
  }, [settings]);
  const handleToggleGlobal = useCallback(
    (next: boolean) => {
      void updateSettings({ globalMemoryInjectionEnabled: next });
    },
    [updateSettings],
  );
  const handleDefaultSync = useCallback(
    (next: RepoSyncStrategy) => {
      void updateSettings({ defaultRepoSyncStrategy: next });
    },
    [updateSettings],
  );
  const handleToggleGuardrails = useCallback(
    (next: boolean) => {
      void updateSettings({ guardrailsEnabled: next });
    },
    [updateSettings],
  );
  const handleToggleTidy = useCallback(
    (next: boolean) => {
      void updateSettings({ nightlyTidyUpEnabled: next });
    },
    [updateSettings],
  );
  const handleToggleScheduler = useCallback(
    (next: boolean) => {
      void updateSettings({ schedulerEnabled: next });
    },
    [updateSettings],
  );
  const handleToggleTeamReadOnly = useCallback(
    (next: boolean) => {
      void updateSettings({ teamMemoryReadOnly: next });
    },
    [updateSettings],
  );
  const handleSavePaths = useCallback(() => {
    void updateSettings({
      defaultBotProvider: providerDraft.trim() || "claude",
      dataDirectory: dataDirDraft.trim(),
      teamSharedMemoryPath: teamPathDraft.trim(),
    });
  }, [dataDirDraft, providerDraft, teamPathDraft, updateSettings]);

  const handleDisableCustom = useCallback(() => {
    const p = normalizeProjectKey(customProjectPath);
    if (!p) return;
    handleToggleProject(p, false);
    setCustomProjectPath("");
  }, [customProjectPath, handleToggleProject]);

  const handleEnableCustom = useCallback(() => {
    const p = normalizeProjectKey(customProjectPath);
    if (!p) return;
    handleToggleProject(p, true);
    setCustomProjectPath("");
  }, [customProjectPath, handleToggleProject]);

  if (settings.status === "loading") {
    return <Loading />;
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View style={styles.errorBox}>
        <Text style={styles.dangerBase}>Failed to load Pony settings: {settings.error}</Text>
        <ActionButton theme={theme} label="Reset Defaults" onPress={handleReset} />
      </View>
    );
  }

  const values = settings.values;
  const merged = effectiveSettings ?? values;
  const extraOverridePaths = Object.keys(merged.projectOverrides);

  return (
    <ScrollView contentContainerStyle={styles.settingsContent}>
      <SettingsSection title="主聊天助理与界面模式">
        <SettingsCard>
          <SettingsSelect
            label="主聊天助理引擎"
            hint="切换主聊天底层使用的 AI 引擎（Claude / Antigravity / Codex），切换后所有个人与团队记忆自动共享。"
            value={values.mainAssistantEngine}
            options={ENGINE_OPTIONS}
            onValueChange={handleMainEngineChange}
          />
          <SettingsSwitch
            label="大众简化模式"
            hint="隐藏 Git、Diff、项目目录等程序员功能，以主聊天、助理与记忆库为主视图。"
            value={values.consumerModeEnabled}
            onValueChange={handleToggleConsumerMode}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Shared Memory & Injection">
        <SettingsCard>
          <SettingsSwitch
            label="Enable Shared Memory by Default"
            hint="Automatically inject Global + Project shared memory and Pony tools into Claude Code, Codex, Antigravity, and other agents. Can be overridden per project below."
            value={values.globalMemoryInjectionEnabled}
            onValueChange={handleToggleGlobal}
          />
          <SettingsSelect
            label="Default Repo Sync Strategy"
            hint="Controls how Pony syncs project AGENTS.md / CLAUDE.md without clobbering existing repository instructions."
            value={values.defaultRepoSyncStrategy}
            options={SYNC_OPTIONS}
            onValueChange={handleDefaultSync}
          />
          <SettingsSwitch
            label="Memory Guardrails (Drop Protection + 14-day Re-add Guard)"
            hint="Restores lines accidentally dropped by direct file edits and prevents stale agent turns from resurrecting forgotten facts."
            value={values.guardrailsEnabled}
            onValueChange={handleToggleGuardrails}
          />
          <SettingsSwitch
            label="Nightly Memory Tidy-up"
            hint="Deterministically migrates transient status lines to monthly journals and collapses duplicates."
            value={values.nightlyTidyUpEnabled}
            onValueChange={handleToggleTidy}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Per-Project Memory Overrides">
        <SettingsCard>
          {projectRefs.length === 0 ? (
            <SettingsRow
              label="No opened projects yet"
              hint="Projects opened in Pony appear here automatically, or add a project directory override below."
            />
          ) : (
            projectRefs.map((ref) => (
              <ProjectOverrideSettingsRow
                key={`${ref.hostId}:${ref.id}`}
                projectRef={ref}
                theme={theme}
                effectiveSettings={merged}
                onToggle={handleToggleProject}
                onChangeStrategy={handleProjectStrategy}
              />
            ))
          )}

          {extraOverridePaths.length > 0 && (
            <View style={styles.dividerTopGap8}>
              <Text style={styles.mutedXsBold}>SAVED DIRECTORY OVERRIDES</Text>
              {extraOverridePaths.map((p) => {
                const ov = merged.projectOverrides[p]!;
                return (
                  <SavedOverrideRow
                    key={p}
                    projectPath={p}
                    enabled={ov.enabled}
                    strategyLabel={ov.repoSyncStrategy ?? values.defaultRepoSyncStrategy}
                    onToggle={handleToggleProject}
                  />
                );
              })}
            </View>
          )}

          <View style={styles.dividerTopGap8}>
            <Text style={styles.labelSm}>Add Custom Project Override</Text>
            <View style={styles.row}>
              <InputField
                theme={theme}
                flex
                value={customProjectPath}
                onChangeText={setCustomProjectPath}
                placeholder="/path/to/project"
              />
              <ActionButton theme={theme} label="Disable" onPress={handleDisableCustom} />
              <ActionButton
                theme={theme}
                label="Enable"
                variant="primary"
                onPress={handleEnableCustom}
              />
            </View>
          </View>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Bots & Automations">
        <SettingsCard>
          <SettingsSwitch
            label="Enable Background Scheduler"
            hint="Runs Cron, Interval, One-shot Wait, and Look Around patrols with zero-token precheck gates."
            value={values.schedulerEnabled}
            onValueChange={handleToggleScheduler}
          />
          <SettingsInput
            label="Default Bot Provider"
            hint="Provider ID for new bots and background tidy-up helpers (e.g. claude, codex, antigravity)."
            initialValue={providerDraft}
            onChangeText={setProviderDraft}
            placeholder="claude"
          />
          <SettingsInput
            label="Pony Data Directory"
            hint="Leave empty for ~/.pony (or PONY_DATA_DIR env var)."
            initialValue={dataDirDraft}
            onChangeText={setDataDirDraft}
            placeholder="~/.pony"
          />
          <SettingsAction
            label="Apply Bot & Path Changes"
            actionLabel="Save"
            onPress={handleSavePaths}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Team Shared Memory (Reserved for Multi-User Mode)">
        <SettingsCard>
          <SettingsInput
            label="Team Memory Directory"
            hint="Optional shared directory mounted across team hosts (injected as Tier 1 team memory)."
            initialValue={teamPathDraft}
            onChangeText={setTeamPathDraft}
            placeholder="(optional)"
          />
          <SettingsSwitch
            label="Keep Team Memory Read-Only"
            hint="Prevents individual agents from mutating team-wide rules directly."
            value={values.teamMemoryReadOnly}
            onValueChange={handleToggleTeamReadOnly}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
