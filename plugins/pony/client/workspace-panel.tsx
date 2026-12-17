import { useCallback, useEffect, useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  useRpc,
  useSubscription,
  useWorkspace,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { BotWorkItem, MemoryEntry, MemoryFactKind } from "../shared/contracts.js";
import { ponyEventsSubscription, ponyRpc } from "../shared/rpc.js";
import {
  isProjectMemoryEnabled,
  normalizeProjectKey,
  type PonySettingsValues,
} from "../shared/settings.js";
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

const FACT_KINDS: readonly MemoryFactKind[] = ["fact", "rule", "preference", "decision", "lesson"];

function PanelMemoryCard({
  theme,
  entry,
  onForget,
}: {
  theme: PluginTheme;
  entry: MemoryEntry;
  onForget: (id: string) => void;
}) {
  const styles = usePonyStyles(theme);
  const handleForget = useCallback(() => {
    onForget(entry.id);
  }, [entry.id, onForget]);

  return (
    <Card theme={theme} compact>
      <View style={styles.rowBetween}>
        <View style={styles.rowWrap}>
          <Badge theme={theme} label={entry.kind} tone="accent" />
          <Text style={styles.mutedXs}>
            {entry.date} · {entry.source}
          </Text>
        </View>
        {!entry.readonly && <ActionButton theme={theme} label="Forget" onPress={handleForget} />}
      </View>
      <Text style={styles.bodySm}>{entry.text}</Text>
    </Card>
  );
}

export function PonyWorkspacePanel({ theme, workspaceId, openScreen }: PluginWorkspacePanelProps) {
  const styles = usePonyStyles(theme);
  const toast = useToast();
  const workspace = useWorkspace(workspaceId);
  const projectPath = workspace
    ? normalizeProjectKey(workspace.projectRootPath ?? workspace.directory)
    : null;

  const getOverview = useRpc(ponyRpc.getOverview);
  const listMemories = useRpc(ponyRpc.listMemories);
  const rememberMemory = useRpc(ponyRpc.rememberMemory);
  const forgetMemory = useRpc(ponyRpc.forgetMemory);
  const listItems = useRpc(ponyRpc.listItems);
  const syncProject = useRpc(ponyRpc.syncProjectInstructions);
  const setOverride = useRpc(ponyRpc.setProjectMemoryOverride);

  const [settings, setSettings] = useState<PonySettingsValues | null>(null);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [items, setItems] = useState<BotWorkItem[]>([]);
  const [newFactText, setNewFactText] = useState("");
  const [newFactKind, setNewFactKind] = useState<MemoryFactKind>("fact");
  const [targetScope, setTargetScope] = useState<"project" | "global">("project");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const overview = await getOverview(EMPTY_OBJECT);
      setSettings(overview.settings);
      if (projectPath) {
        const [memRes, itemRes] = await Promise.all([
          listMemories({ scopeKind: "project", scopeId: projectPath, limit: 40 }),
          listItems({ projectPath, includeClosed: false }),
        ]);
        setMemories(memRes.entries);
        setItems(itemRes.items);
      } else {
        const memRes = await listMemories({ scopeKind: "global", scopeId: "default", limit: 40 });
        setMemories(memRes.entries);
      }
    } catch {
      // ignore offline
    }
  }, [getOverview, listItems, listMemories, projectPath]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handleEvent = useCallback(() => {
    void reload();
  }, [reload]);
  useSubscription(ponyEventsSubscription, EMPTY_OBJECT, handleEvent);

  const enabled = settings ? isProjectMemoryEnabled(settings, projectPath) : true;

  const handleToggle = useCallback(() => {
    if (!projectPath) return;
    setBusy(true);
    void setOverride({ projectPath, enabled: !enabled })
      .then(() => {
        toast.show(
          !enabled ? "Project memory injection enabled" : "Project memory injection paused",
          { variant: "success" },
        );
        return reload();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  }, [enabled, projectPath, reload, setOverride, toast]);

  const handleSync = useCallback(() => {
    if (!projectPath) return;
    setBusy(true);
    void syncProject({ projectPath })
      .then((res) => {
        toast.show(`Synced (${res.strategy}): ${res.updatedFiles.length} file(s)`, {
          variant: "success",
        });
        return reload();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  }, [projectPath, reload, syncProject, toast]);

  const handleRemember = useCallback(() => {
    const text = newFactText.trim();
    if (!text) return;
    setBusy(true);
    const scopeKind = targetScope === "project" && projectPath ? "project" : "global";
    const scopeId = scopeKind === "project" && projectPath ? projectPath : "default";
    void rememberMemory({ scopeKind, scopeId, kind: newFactKind, text })
      .then(() => {
        setNewFactText("");
        toast.show(`Saved to ${scopeKind} memory`, { variant: "success" });
        return reload();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  }, [newFactKind, newFactText, projectPath, reload, rememberMemory, targetScope, toast]);

  const handleForget = useCallback(
    (id: string) => {
      void forgetMemory({ id }).then(() => reload());
    },
    [forgetMemory, reload],
  );

  const handleOpenHub = useCallback(() => {
    openScreen({ screenId: "pony" });
  }, [openScreen]);

  return (
    <ScrollView contentContainerStyle={styles.panelContent}>
      <Card theme={theme}>
        <View style={styles.rowBetween}>
          <Text style={styles.titleBase}>Pony Shared Memory</Text>
          <Badge
            theme={theme}
            label={enabled ? "Injecting" : "Paused"}
            tone={enabled ? "success" : "warning"}
          />
        </View>
        <Text style={styles.mutedXs} numberOfLines={2}>
          {projectPath ?? "No workspace directory detected"}
        </Text>
        <View style={styles.rowWrap}>
          {projectPath && (
            <>
              <ActionButton
                theme={theme}
                label={enabled ? "Pause for Project" : "Enable for Project"}
                disabled={busy}
                onPress={handleToggle}
              />
              <ActionButton
                theme={theme}
                label="Sync AGENTS.md"
                disabled={busy}
                onPress={handleSync}
              />
            </>
          )}
          <ActionButton
            theme={theme}
            label="Open Pony Hub"
            variant="primary"
            onPress={handleOpenHub}
          />
        </View>
      </Card>

      <Card theme={theme}>
        <Text style={styles.titleSm}>Quick Remember</Text>
        <View style={styles.rowWrap}>
          <Chip
            theme={theme}
            label="Project"
            value="project"
            active={targetScope === "project"}
            onSelect={setTargetScope}
          />
          <Chip
            theme={theme}
            label="Global"
            value="global"
            active={targetScope === "global"}
            onSelect={setTargetScope}
          />
          {FACT_KINDS.map((k) => (
            <Chip
              key={k}
              theme={theme}
              label={k}
              value={k}
              active={newFactKind === k}
              onSelect={setNewFactKind}
            />
          ))}
        </View>
        <InputField
          theme={theme}
          value={newFactText}
          onChangeText={setNewFactText}
          placeholder="Remember a rule, preference, or architectural decision..."
          multiline
          heightPreset={56}
        />
        <ActionButton
          theme={theme}
          label="Save Memory"
          variant="primary"
          disabled={busy || !newFactText.trim()}
          onPress={handleRemember}
        />
      </Card>

      <View style={styles.listGap}>
        <Text style={styles.titleSm}>Project Memory ({memories.length})</Text>
        {memories.length === 0 ? (
          <EmptyState theme={theme} message="No project memory entries yet." />
        ) : (
          memories
            .slice(0, 15)
            .map((entry) => (
              <PanelMemoryCard key={entry.id} theme={theme} entry={entry} onForget={handleForget} />
            ))
        )}
      </View>

      {items.length > 0 && (
        <View style={styles.listGap}>
          <Text style={styles.titleSm}>Open Work Items ({items.length})</Text>
          {items.slice(0, 8).map((item) => (
            <Card key={item.id} theme={theme} compact>
              <View style={styles.rowWrap}>
                <Badge theme={theme} label={`#${item.number} ${item.state}`} />
                <Text style={styles.labelSm}>{item.title}</Text>
              </View>
            </Card>
          ))}
        </View>
      )}
    </ScrollView>
  );
}
