import { useCallback, useState } from "react";
import type { PluginProjectSnapshot, PluginTheme } from "@getpaseo/plugin";
import { useProject, useProjects, useRpc } from "@getpaseo/plugin/client";
import { useToast, type ProjectIconProps } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { RepoSyncStrategy } from "../shared/contracts.js";
import { ponyRpc } from "../shared/rpc.js";
import {
  isProjectMemoryEnabled,
  normalizeProjectKey,
  resolveProjectSyncStrategy,
  type PonySettingsValues,
} from "../shared/settings.js";
import {
  ActionButton,
  Badge,
  Card,
  Chip,
  EmptyState,
  InputField,
  usePonyStyles,
} from "./theme-styles.js";

const SYNC_STRATEGIES: readonly RepoSyncStrategy[] = ["reference", "merge", "separate"];

function ProjectCardRow({
  projectRef,
  theme,
  settings,
  onToggle,
  onStrategy,
  onSync,
}: {
  projectRef: ProjectIconProps["project"];
  theme: PluginTheme;
  settings: PonySettingsValues;
  onToggle: (projectPath: string, enabled: boolean) => void;
  onStrategy: (projectPath: string, strategy: RepoSyncStrategy) => void;
  onSync: (projectPath: string) => void;
}) {
  const styles = usePonyStyles(theme);
  const project: PluginProjectSnapshot | null = useProject(projectRef);
  const enabled = project ? isProjectMemoryEnabled(settings, project.rootPath) : true;
  const strategy = project ? resolveProjectSyncStrategy(settings, project.rootPath) : "reference";

  const handleToggle = useCallback(() => {
    if (project) onToggle(project.rootPath, !enabled);
  }, [enabled, onToggle, project]);

  const handleStrategy = useCallback(
    (next: RepoSyncStrategy) => {
      if (project) onStrategy(project.rootPath, next);
    },
    [onStrategy, project],
  );

  const handleSync = useCallback(() => {
    if (project) onSync(project.rootPath);
  }, [onSync, project]);

  if (!project) return null;

  return (
    <Card theme={theme}>
      <View style={styles.rowBetween}>
        <View style={styles.flex1}>
          <Text style={styles.titleBase}>{project.displayName}</Text>
          <Text style={styles.mutedXs}>{project.rootPath}</Text>
        </View>
        <Badge
          theme={theme}
          label={enabled ? "Memory ON" : "Memory OFF"}
          tone={enabled ? "success" : "warning"}
        />
      </View>
      <View style={styles.rowWrap}>
        <ActionButton
          theme={theme}
          label={enabled ? "Disable Injection" : "Enable Injection"}
          variant={enabled ? "secondary" : "primary"}
          onPress={handleToggle}
        />
        {SYNC_STRATEGIES.map((s) => (
          <Chip
            key={s}
            theme={theme}
            label={s}
            value={s}
            active={strategy === s}
            onSelect={handleStrategy}
          />
        ))}
        <ActionButton theme={theme} label="Sync AGENTS.md" onPress={handleSync} />
      </View>
    </Card>
  );
}

function OverrideDirectoryCard({
  theme,
  projectPath,
  enabled,
  onToggle,
  onSync,
}: {
  theme: PluginTheme;
  projectPath: string;
  enabled: boolean;
  onToggle: (projectPath: string, enabled: boolean) => void;
  onSync: (projectPath: string) => void;
}) {
  const styles = usePonyStyles(theme);
  const handleToggle = useCallback(() => {
    onToggle(projectPath, !enabled);
  }, [enabled, onToggle, projectPath]);
  const handleSync = useCallback(() => {
    onSync(projectPath);
  }, [onSync, projectPath]);

  return (
    <Card theme={theme}>
      <View style={styles.rowBetween}>
        <Text style={styles.labelSmFlex}>{projectPath}</Text>
        <Badge
          theme={theme}
          label={enabled ? "Memory ON" : "Memory OFF"}
          tone={enabled ? "success" : "warning"}
        />
      </View>
      <View style={styles.rowWrap}>
        <ActionButton theme={theme} label={enabled ? "Disable" : "Enable"} onPress={handleToggle} />
        <ActionButton theme={theme} label="Sync AGENTS.md" onPress={handleSync} />
      </View>
    </Card>
  );
}

export function PonyProjectsTab({
  theme,
  settings,
  onChanged,
}: {
  theme: PluginTheme;
  settings: PonySettingsValues;
  onChanged: () => Promise<void>;
}) {
  const styles = usePonyStyles(theme);
  const toast = useToast();
  const projectRefs = useProjects();

  const setProjectOverride = useRpc(ponyRpc.setProjectMemoryOverride);
  const syncProjectInstructions = useRpc(ponyRpc.syncProjectInstructions);

  const [customProjectInput, setCustomProjectInput] = useState("");

  const handleToggleProject = useCallback(
    (projectPath: string, enabled: boolean) => {
      void setProjectOverride({ projectPath, enabled })
        .then(() => {
          toast.show(`${enabled ? "Enabled" : "Disabled"} memory for ${projectPath}`, {
            variant: "success",
          });
          return onChanged();
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [onChanged, setProjectOverride, toast],
  );

  const handleProjectStrategy = useCallback(
    (projectPath: string, repoSyncStrategy: RepoSyncStrategy) => {
      const enabled = isProjectMemoryEnabled(settings, projectPath);
      void setProjectOverride({ projectPath, enabled, repoSyncStrategy })
        .then(() => {
          toast.show(`Repo sync strategy → ${repoSyncStrategy}`, { variant: "success" });
          return onChanged();
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [onChanged, setProjectOverride, settings, toast],
  );

  const handleProjectSync = useCallback(
    (projectPath: string) => {
      void syncProjectInstructions({ projectPath })
        .then((res) => {
          toast.show(
            `Synced (${res.strategy}): ${res.updatedFiles.join(", ") || "no file changes"}`,
            { variant: "success" },
          );
          return undefined;
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [syncProjectInstructions, toast],
  );

  const handleEnableCustom = useCallback(() => {
    const p = normalizeProjectKey(customProjectInput);
    if (!p) return;
    handleToggleProject(p, true);
    setCustomProjectInput("");
  }, [customProjectInput, handleToggleProject]);

  const handleDisableCustom = useCallback(() => {
    const p = normalizeProjectKey(customProjectInput);
    if (!p) return;
    handleToggleProject(p, false);
    setCustomProjectInput("");
  }, [customProjectInput, handleToggleProject]);

  const overrideEntries = Object.entries(settings.projectOverrides);

  return (
    <View style={styles.sectionGap}>
      <Card theme={theme}>
        <Text style={styles.titleBase}>Per-Project Memory Injection & Repo Sync</Text>
        <Text style={styles.mutedXs}>
          Global Default: {settings.globalMemoryInjectionEnabled ? "ON" : "OFF"} · Default Repo
          Sync: {settings.defaultRepoSyncStrategy}. Toggle any project below (also available in
          Settings).
        </Text>
        <View style={styles.row}>
          <InputField
            testID="pony-project-path-input"
            theme={theme}
            flex
            value={customProjectInput}
            onChangeText={setCustomProjectInput}
            placeholder="Add or toggle project directory path (/workspace/my-app)"
          />
          <ActionButton
            theme={theme}
            label="Enable"
            variant="primary"
            onPress={handleEnableCustom}
          />
          <ActionButton theme={theme} label="Disable" onPress={handleDisableCustom} />
        </View>
      </Card>

      {projectRefs.map((ref) => (
        <ProjectCardRow
          key={`${ref.hostId}:${ref.id}`}
          projectRef={ref}
          theme={theme}
          settings={settings}
          onToggle={handleToggleProject}
          onStrategy={handleProjectStrategy}
          onSync={handleProjectSync}
        />
      ))}

      {overrideEntries.map(([projectPath, override]) => (
        <OverrideDirectoryCard
          key={projectPath}
          theme={theme}
          projectPath={projectPath}
          enabled={override.enabled}
          onToggle={handleToggleProject}
          onSync={handleProjectSync}
        />
      ))}

      {projectRefs.length === 0 && overrideEntries.length === 0 && (
        <EmptyState
          theme={theme}
          message="No opened Paseo projects yet. Add a project directory above or open a workspace."
        />
      )}
    </View>
  );
}
