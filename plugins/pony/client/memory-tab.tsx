import { useCallback, useEffect, useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type {
  BotRecord,
  MemoryAuditRecord,
  MemoryEntry,
  MemoryFactKind,
  MemoryScopeKind,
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

const FACT_KINDS: readonly MemoryFactKind[] = ["fact", "rule", "preference", "decision", "lesson"];
const MEMORY_SCOPES: readonly MemoryScopeKind[] = ["global", "project", "bot", "team"];

function scopeChipLabel(scope: MemoryScopeKind, teamWritable: boolean): string {
  if (scope === "team") {
    return teamWritable ? "Team (Shared)" : "Team (Read-only)";
  }
  return scope.charAt(0).toUpperCase() + scope.slice(1);
}

function MemoryEntryCard({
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
          <Badge theme={theme} label={entry.scopeKind} />
          <Badge theme={theme} label={entry.kind} tone="accent" />
          {entry.topic && <Badge theme={theme} label={`#${entry.topic}`} />}
          <Text style={styles.mutedXs}>
            {entry.date} · from: {entry.source}
          </Text>
        </View>
        {!entry.readonly && (
          <ActionButton
            testID={`pony-forget-${entry.id}`}
            theme={theme}
            label="Forget"
            onPress={handleForget}
          />
        )}
      </View>
      <Text style={styles.bodySm}>{entry.text}</Text>
    </Card>
  );
}

function AuditRow({
  theme,
  record,
  onUndo,
}: {
  theme: PluginTheme;
  record: MemoryAuditRecord;
  onUndo: (auditId: string) => void;
}) {
  const styles = usePonyStyles(theme);
  const handleUndo = useCallback(() => {
    onUndo(record.id);
  }, [onUndo, record.id]);
  const tone =
    record.action === "drop_restored" || record.action === "readd_blocked" ? "warning" : "neutral";

  return (
    <View style={styles.dividerTopRow}>
      <View style={styles.flex1Gap2}>
        <View style={styles.rowWrap}>
          <Badge theme={theme} label={record.action} tone={tone} />
          <Text style={styles.mutedXs}>
            {record.actor.displayName} · {record.createdAt.slice(0, 19).replace("T", " ")}
          </Text>
        </View>
        <Text style={styles.bodyXs}>{record.summary}</Text>
      </View>
      {record.undoable && !record.undone && (
        <ActionButton
          testID={`pony-undo-${record.id}`}
          theme={theme}
          label="Undo"
          onPress={handleUndo}
        />
      )}
      {record.undone && <Badge theme={theme} label="Undone" />}
    </View>
  );
}

export function PonyMemoryTab({
  theme,
  bots,
  initialQuery,
  refreshToken,
  onChanged,
}: {
  theme: PluginTheme;
  bots: BotRecord[];
  initialQuery: string;
  refreshToken: number;
  onChanged: () => Promise<void>;
}) {
  const styles = usePonyStyles(theme);
  const toast = useToast();

  const listMemories = useRpc(ponyRpc.listMemories);
  const rememberMemory = useRpc(ponyRpc.rememberMemory);
  const forgetMemory = useRpc(ponyRpc.forgetMemory);
  const listMemoryAudit = useRpc(ponyRpc.listMemoryAudit);
  const undoMemoryAudit = useRpc(ponyRpc.undoMemoryAudit);
  const runMemoryTidyUp = useRpc(ponyRpc.runMemoryTidyUp);
  const getSessionContext = useRpc(ponyRpc.getSessionContext);

  const [teamWritable, setTeamWritable] = useState(false);

  useEffect(() => {
    void getSessionContext(EMPTY_OBJECT)
      .then((ctx) => {
        setTeamWritable(Boolean(ctx.teamMemoryPath) && !ctx.teamMemoryReadOnly);
        return undefined;
      })
      .catch(() => undefined);
  }, [getSessionContext]);

  const [memScope, setMemScope] = useState<MemoryScopeKind>("global");
  const [memScopeId, setMemScopeId] = useState("default");
  const [memQuery, setMemQuery] = useState(initialQuery);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [auditRecords, setAuditRecords] = useState<MemoryAuditRecord[]>([]);
  const [showAudit, setShowAudit] = useState(true);
  const [newMemKind, setNewMemKind] = useState<MemoryFactKind>("fact");
  const [newMemText, setNewMemText] = useState("");
  const [newMemTopic, setNewMemTopic] = useState("");

  const loadMemoryData = useCallback(async () => {
    try {
      const effectiveScopeId =
        memScope === "global" || memScope === "team" ? "default" : memScopeId.trim();
      const [memRes, audRes] = await Promise.all([
        listMemories({
          scopeKind: memScope,
          scopeId: effectiveScopeId || undefined,
          query: memQuery.trim() || undefined,
          limit: 100,
        }),
        listMemoryAudit({
          scopeKind: memScope,
          scopeId: effectiveScopeId || undefined,
          limit: 40,
        }),
      ]);
      setMemories(memRes.entries);
      setAuditRecords(audRes.records);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [listMemories, listMemoryAudit, memQuery, memScope, memScopeId, toast]);

  useEffect(() => {
    void loadMemoryData();
  }, [loadMemoryData, refreshToken]);

  const handleSelectScope = useCallback(
    (scope: MemoryScopeKind) => {
      setMemScope(scope);
      if (scope === "global" || scope === "team") {
        setMemScopeId("default");
      } else if (scope === "bot" && bots.length > 0) {
        setMemScopeId(bots[0]!.id);
      } else if (scope === "project") {
        setMemScopeId("");
      }
    },
    [bots],
  );

  const handleSearch = useCallback(() => {
    void loadMemoryData();
  }, [loadMemoryData]);

  const handleTidyUp = useCallback(() => {
    const scopeId = memScope === "global" || memScope === "team" ? "default" : memScopeId.trim();
    if ((memScope === "project" || memScope === "bot") && !scopeId) {
      toast.error(`Please select a ${memScope} first.`);
      return;
    }
    void runMemoryTidyUp({ scopeKind: memScope, scopeId, useBackgroundAgent: false })
      .then((res) => {
        toast.show(res.summary, { variant: "success" });
        return loadMemoryData();
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [loadMemoryData, memScope, memScopeId, runMemoryTidyUp, toast]);

  const handleRemember = useCallback(() => {
    const text = newMemText.trim();
    if (!text) return;
    const scopeId = memScope === "global" || memScope === "team" ? "default" : memScopeId.trim();
    if ((memScope === "project" || memScope === "bot") && !scopeId) {
      toast.error(`Please specify a ${memScope} identifier first.`);
      return;
    }
    void rememberMemory({
      scopeKind: memScope,
      scopeId,
      kind: newMemKind,
      text,
      topic: newMemTopic.trim() || null,
    })
      .then((res) => {
        setNewMemText("");
        setNewMemTopic("");
        toast.show(
          res.deduplicated ? "Already in memory (deduplicated)" : "Saved to shared memory",
          { variant: "success" },
        );
        return Promise.all([loadMemoryData(), onChanged()]);
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [
    loadMemoryData,
    memScope,
    memScopeId,
    newMemKind,
    newMemText,
    newMemTopic,
    onChanged,
    rememberMemory,
    toast,
  ]);

  const handleForget = useCallback(
    (id: string) => {
      void forgetMemory({ id, reason: "user-forget" })
        .then(() => {
          toast.show("Forgot memory (14-day Re-add Guard active; undoable in Audit Log)", {
            variant: "info",
          });
          return Promise.all([loadMemoryData(), onChanged()]);
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [forgetMemory, loadMemoryData, onChanged, toast],
  );

  const handleUndo = useCallback(
    (auditId: string) => {
      void undoMemoryAudit({ auditId })
        .then((res) => {
          toast.show(res.message, { variant: res.undone ? "success" : "warning" });
          return Promise.all([loadMemoryData(), onChanged()]);
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [loadMemoryData, onChanged, toast, undoMemoryAudit],
  );

  const handleToggleAudit = useCallback(() => {
    setShowAudit((v) => !v);
  }, []);

  return (
    <View style={styles.sectionGap}>
      <Card theme={theme}>
        <Text style={styles.titleBase}>Four-Tier Cross-Agent Shared Memory</Text>
        <View style={styles.rowWrap}>
          {MEMORY_SCOPES.map((scope) => (
            <Chip
              key={scope}
              testID={`pony-scope-${scope}`}
              theme={theme}
              label={scopeChipLabel(scope, teamWritable)}
              value={scope}
              active={memScope === scope}
              onSelect={handleSelectScope}
            />
          ))}
        </View>

        {memScope === "project" && (
          <InputField
            theme={theme}
            value={memScopeId}
            onChangeText={setMemScopeId}
            placeholder="Project root path (e.g. /Users/you/repo)"
          />
        )}

        {memScope === "bot" && (
          <View style={styles.rowWrap}>
            {bots.map((b) => (
              <Chip
                key={b.id}
                theme={theme}
                label={b.name}
                value={b.id}
                active={memScopeId === b.id}
                onSelect={setMemScopeId}
              />
            ))}
          </View>
        )}

        <View style={styles.row}>
          <InputField
            testID="pony-memory-search-input"
            theme={theme}
            flex
            value={memQuery}
            onChangeText={setMemQuery}
            placeholder="FTS5 search across memories (English & 中文 supported)..."
          />
          <ActionButton
            testID="pony-memory-search-btn"
            theme={theme}
            label="Search"
            onPress={handleSearch}
          />
          <ActionButton theme={theme} label="Tidy-up (Zero-LLM)" onPress={handleTidyUp} />
        </View>
      </Card>

      {(memScope !== "team" || teamWritable) && (
        <Card theme={theme}>
          <Text style={styles.titleSm}>Remember Fact into {memScope.toUpperCase()}</Text>
          <View style={styles.rowWrap}>
            {FACT_KINDS.map((k) => (
              <Chip
                key={k}
                theme={theme}
                label={k}
                value={k}
                active={newMemKind === k}
                onSelect={setNewMemKind}
              />
            ))}
          </View>
          <InputField
            testID="pony-memory-text-input"
            theme={theme}
            value={newMemText}
            onChangeText={setNewMemText}
            placeholder="Write a concise rule, preference, decision, or lesson..."
            multiline
            heightPreset={60}
          />
          <View style={styles.row}>
            <InputField
              theme={theme}
              flex
              value={newMemTopic}
              onChangeText={setNewMemTopic}
              placeholder="Optional topic file slug (e.g. architecture, deploy)"
            />
            <ActionButton
              testID="pony-memory-save-btn"
              theme={theme}
              label="Remember"
              variant="primary"
              disabled={!newMemText.trim()}
              onPress={handleRemember}
            />
          </View>
        </Card>
      )}

      <View style={styles.listGap}>
        <Text style={styles.titleSm}>Entries ({memories.length})</Text>
        {memories.length === 0 ? (
          <EmptyState theme={theme} message="No memory entries found for this scope/query." />
        ) : (
          memories.map((entry) => (
            <MemoryEntryCard key={entry.id} theme={theme} entry={entry} onForget={handleForget} />
          ))
        )}
      </View>

      <Card theme={theme}>
        <View style={styles.rowBetween}>
          <Text style={styles.titleSm}>
            Audit Log & Conflict-Aware Undo ({auditRecords.length})
          </Text>
          <ActionButton
            theme={theme}
            label={showAudit ? "Hide" : "Show"}
            onPress={handleToggleAudit}
          />
        </View>
        {showAudit &&
          (auditRecords.length === 0 ? (
            <Text style={styles.mutedXs}>No audit records yet.</Text>
          ) : (
            auditRecords
              .slice(0, 20)
              .map((rec) => (
                <AuditRow key={rec.id} theme={theme} record={rec} onUndo={handleUndo} />
              ))
          ))}
      </Card>
    </View>
  );
}
