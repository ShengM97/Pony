import { useCallback, useEffect, useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type {
  AutomationKind,
  AutomationRule,
  AutomationRun,
  BotRecord,
  BotWorkItem,
  WorkItemState,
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

const AUTOMATION_KINDS: readonly AutomationKind[] = ["cron", "interval", "once", "look_around"];

function itemStateTone(state: WorkItemState): "warning" | "success" | "accent" | "neutral" {
  if (state === "needs_you") return "warning";
  if (state === "done") return "success";
  if (state === "working") return "accent";
  return "neutral";
}

function WorkItemRow({
  theme,
  item,
  onUpdateState,
}: {
  theme: PluginTheme;
  item: BotWorkItem;
  onUpdateState: (item: BotWorkItem, state: WorkItemState) => void;
}) {
  const styles = usePonyStyles(theme);
  const handleWorking = useCallback(() => onUpdateState(item, "working"), [item, onUpdateState]);
  const handleNeedsYou = useCallback(() => onUpdateState(item, "needs_you"), [item, onUpdateState]);
  const handleDone = useCallback(() => onUpdateState(item, "done"), [item, onUpdateState]);

  return (
    <View style={styles.dividerTop}>
      <View style={styles.rowBetween}>
        <View style={styles.rowWrap}>
          <Badge
            theme={theme}
            label={`#${item.number} ${item.state}`}
            tone={itemStateTone(item.state)}
          />
          <Text style={styles.titleSm}>{item.title}</Text>
          <Text style={styles.mutedXs}>v{item.version}</Text>
        </View>
      </View>
      {item.notes.length > 0 && <Text style={styles.mutedXs}>{item.notes}</Text>}
      {item.state !== "done" && item.state !== "canceled" && (
        <View style={styles.rowWrap}>
          <ActionButton theme={theme} label="Working" onPress={handleWorking} />
          <ActionButton theme={theme} label="Needs You" onPress={handleNeedsYou} />
          <ActionButton
            testID={`pony-item-close-${item.id}`}
            theme={theme}
            label="Close Done"
            variant="primary"
            onPress={handleDone}
          />
        </View>
      )}
    </View>
  );
}

function AutomationRow({
  theme,
  rule,
  onRunNow,
  onDelete,
}: {
  theme: PluginTheme;
  rule: AutomationRule;
  onRunNow: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const styles = usePonyStyles(theme);
  const handleRun = useCallback(() => onRunNow(rule.id), [onRunNow, rule.id]);
  const handleDelete = useCallback(() => onDelete(rule.id), [onDelete, rule.id]);

  let scheduleLabel = rule.deadlineAt ?? "once";
  if (rule.cron) scheduleLabel = rule.cron;
  else if (rule.intervalMinutes) scheduleLabel = `every ${rule.intervalMinutes}m`;

  return (
    <View style={styles.dividerTop}>
      <View style={styles.rowBetween}>
        <View style={styles.rowWrap}>
          <Badge theme={theme} label={rule.kind} tone="accent" />
          <Badge
            theme={theme}
            label={rule.enabled ? rule.lastStatus : "paused"}
            tone={rule.lastStatus === "failed" ? "danger" : "neutral"}
          />
          <Text style={styles.titleSm}>{rule.name}</Text>
        </View>
        <View style={styles.rowWrap}>
          <ActionButton theme={theme} label="Run Now" onPress={handleRun} />
          <ActionButton theme={theme} label="Delete" variant="danger" onPress={handleDelete} />
        </View>
      </View>
      <Text style={styles.mutedXs}>
        Schedule: {scheduleLabel}
        {rule.precheckCommand ? ` · Precheck: ${rule.precheckCommand}` : ""}
        {rule.nextRunAt ? ` · Next: ${rule.nextRunAt.slice(0, 16).replace("T", " ")}` : ""}
      </Text>
    </View>
  );
}

export function PonyWorkTab({
  theme,
  bots,
  refreshToken,
  onChanged,
}: {
  theme: PluginTheme;
  bots: BotRecord[];
  refreshToken: number;
  onChanged: () => Promise<void>;
}) {
  const styles = usePonyStyles(theme);
  const toast = useToast();

  const listItems = useRpc(ponyRpc.listItems);
  const upsertItem = useRpc(ponyRpc.upsertItem);
  const closeItem = useRpc(ponyRpc.closeItem);
  const listAutomations = useRpc(ponyRpc.listAutomations);
  const upsertAutomation = useRpc(ponyRpc.upsertAutomation);
  const deleteAutomation = useRpc(ponyRpc.deleteAutomation);
  const runAutomationNow = useRpc(ponyRpc.runAutomationNow);

  const [items, setItems] = useState<BotWorkItem[]>([]);
  const [showClosedItems, setShowClosedItems] = useState(false);
  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemNotes, setNewItemNotes] = useState("");
  const [newItemBotId, setNewItemBotId] = useState<string>("");

  const [automations, setAutomations] = useState<AutomationRule[]>([]);
  const [recentRuns, setRecentRuns] = useState<AutomationRun[]>([]);
  const [newAutoBotId, setNewAutoBotId] = useState<string>(bots[0]?.id ?? "");
  const [newAutoName, setNewAutoName] = useState("");
  const [newAutoKind, setNewAutoKind] = useState<AutomationKind>("cron");
  const [newAutoCron, setNewAutoCron] = useState("0 9 * * 1-5");
  const [newAutoInterval, setNewAutoInterval] = useState("60");
  const [newAutoPrecheck, setNewAutoPrecheck] = useState("");
  const [newAutoPrompt, setNewAutoPrompt] = useState("");

  useEffect(() => {
    if (bots.length === 0) return;
    setNewAutoBotId((prev) => (prev && bots.some((b) => b.id === prev) ? prev : bots[0]!.id));
  }, [bots]);

  const loadWorkData = useCallback(async () => {
    try {
      const [itemRes, autoRes] = await Promise.all([
        listItems({ includeClosed: showClosedItems }),
        listAutomations(EMPTY_OBJECT),
      ]);
      setItems(itemRes.items);
      setAutomations(autoRes.automations);
      setRecentRuns(autoRes.recentRuns);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [listAutomations, listItems, showClosedItems, toast]);

  useEffect(() => {
    void loadWorkData();
  }, [loadWorkData, refreshToken]);

  const handleToggleShowClosed = useCallback(() => {
    setShowClosedItems((v) => !v);
  }, []);

  const handleCreateItem = useCallback(() => {
    if (!newItemTitle.trim()) return;
    void upsertItem({
      title: newItemTitle.trim(),
      notes: newItemNotes.trim(),
      botId: newItemBotId || null,
      state: "planned",
    })
      .then(() => {
        setNewItemTitle("");
        setNewItemNotes("");
        toast.show("Created work item", { variant: "success" });
        return Promise.all([loadWorkData(), onChanged()]);
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [loadWorkData, newItemBotId, newItemNotes, newItemTitle, onChanged, toast, upsertItem]);

  const handleUpdateItemState = useCallback(
    (item: BotWorkItem, state: WorkItemState) => {
      const task =
        state === "done" || state === "canceled"
          ? closeItem({ id: item.id, state }).then((res) => {
              toast.show(
                `Closed #${res.item.number} (${res.stoppedAutomations} linked automation(s) stopped)`,
                { variant: "success" },
              );
              return undefined;
            })
          : upsertItem({
              id: item.id,
              expectedVersion: item.version,
              title: item.title,
              notes: item.notes,
              state,
            }).then(() => {
              toast.show(`Updated #${item.number} → ${state}`, { variant: "success" });
              return undefined;
            });

      void task
        .then(() => Promise.all([loadWorkData(), onChanged()]))
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [closeItem, loadWorkData, onChanged, toast, upsertItem],
  );

  const handleCreateAutomation = useCallback(() => {
    if (!newAutoBotId || !newAutoName.trim() || !newAutoPrompt.trim()) {
      toast.error("Bot, automation name, and prompt are required.");
      return;
    }
    void upsertAutomation({
      botId: newAutoBotId,
      name: newAutoName.trim(),
      kind: newAutoKind,
      cron: newAutoKind === "cron" || newAutoKind === "look_around" ? newAutoCron.trim() : null,
      intervalMinutes:
        newAutoKind === "interval" ? Math.max(1, Number(newAutoInterval) || 60) : null,
      precheckCommand: newAutoPrecheck.trim() || null,
      prompt: newAutoPrompt.trim(),
      readOnly: newAutoKind === "look_around",
      enabled: true,
    })
      .then(() => {
        setNewAutoName("");
        setNewAutoPrecheck("");
        setNewAutoPrompt("");
        toast.show("Saved automation schedule", { variant: "success" });
        return Promise.all([loadWorkData(), onChanged()]);
      })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  }, [
    loadWorkData,
    newAutoBotId,
    newAutoCron,
    newAutoInterval,
    newAutoKind,
    newAutoName,
    newAutoPrecheck,
    newAutoPrompt,
    onChanged,
    toast,
    upsertAutomation,
  ]);

  const handleRunNow = useCallback(
    (id: string) => {
      void runAutomationNow({ id, skipPrecheck: false })
        .then((r) => {
          toast.show(`Run ${r.run.status}: ${r.run.summary}`, {
            variant: r.run.status === "failed" ? "error" : "info",
          });
          return loadWorkData();
        })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [loadWorkData, runAutomationNow, toast],
  );

  const handleDeleteAutomation = useCallback(
    (id: string) => {
      void deleteAutomation({ id })
        .then(() => Promise.all([loadWorkData(), onChanged()]))
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
    },
    [deleteAutomation, loadWorkData, onChanged, toast],
  );

  return (
    <View style={styles.sectionGap}>
      <Card theme={theme}>
        <View style={styles.rowBetween}>
          <Text style={styles.titleBase}>Work Items (6-State Machine)</Text>
          <Chip
            theme={theme}
            label={showClosedItems ? "Showing Closed" : "Active Only"}
            active={showClosedItems}
            onPress={handleToggleShowClosed}
          />
        </View>
        <InputField
          testID="pony-item-title-input"
          theme={theme}
          value={newItemTitle}
          onChangeText={setNewItemTitle}
          placeholder="New work item title..."
        />
        <InputField
          theme={theme}
          value={newItemNotes}
          onChangeText={setNewItemNotes}
          placeholder="Notes, PR links, or acceptance criteria..."
          multiline
          heightPreset={48}
        />
        {bots.length > 0 && (
          <View style={styles.rowWrap}>
            <Text style={styles.mutedXs}>Assign Bot:</Text>
            <Chip
              theme={theme}
              label="Unassigned"
              value=""
              active={newItemBotId === ""}
              onSelect={setNewItemBotId}
            />
            {bots.map((b) => (
              <Chip
                key={b.id}
                theme={theme}
                label={b.name}
                value={b.id}
                active={newItemBotId === b.id}
                onSelect={setNewItemBotId}
              />
            ))}
          </View>
        )}
        <ActionButton
          testID="pony-item-create-btn"
          theme={theme}
          label="Create Work Item"
          variant="primary"
          disabled={!newItemTitle.trim()}
          onPress={handleCreateItem}
        />

        {items.length === 0 ? (
          <EmptyState theme={theme} message="No work items yet." />
        ) : (
          items.map((item) => (
            <WorkItemRow
              key={item.id}
              theme={theme}
              item={item}
              onUpdateState={handleUpdateItemState}
            />
          ))
        )}
      </Card>

      <Card theme={theme}>
        <Text style={styles.titleBase}>Bot Automations (Cron / Interval / Wait / Look Around)</Text>
        {bots.length === 0 ? (
          <Text style={styles.mutedXs}>Create a Bot first to attach scheduled automations.</Text>
        ) : (
          <View style={styles.listGap}>
            <View style={styles.rowWrap}>
              {bots.map((b) => (
                <Chip
                  key={b.id}
                  theme={theme}
                  label={b.name}
                  value={b.id}
                  active={newAutoBotId === b.id}
                  onSelect={setNewAutoBotId}
                />
              ))}
            </View>
            <View style={styles.rowWrap}>
              {AUTOMATION_KINDS.map((k) => (
                <Chip
                  key={k}
                  theme={theme}
                  label={k}
                  value={k}
                  active={newAutoKind === k}
                  onSelect={setNewAutoKind}
                />
              ))}
            </View>
            <InputField
              testID="pony-auto-name-input"
              theme={theme}
              value={newAutoName}
              onChangeText={setNewAutoName}
              placeholder="Automation name (e.g. Morning PR Triage)"
            />
            {(newAutoKind === "cron" || newAutoKind === "look_around") && (
              <InputField
                theme={theme}
                value={newAutoCron}
                onChangeText={setNewAutoCron}
                placeholder="Cron expression (5 fields, e.g. 0 9 * * 1-5)"
              />
            )}
            {newAutoKind === "interval" && (
              <InputField
                theme={theme}
                value={newAutoInterval}
                onChangeText={setNewAutoInterval}
                placeholder="Interval in minutes (e.g. 60)"
              />
            )}
            <InputField
              theme={theme}
              value={newAutoPrecheck}
              onChangeText={setNewAutoPrecheck}
              placeholder="Optional zero-token shell precheck (exit 0 = wake bot, non-zero = skip)"
            />
            <InputField
              testID="pony-auto-prompt-input"
              theme={theme}
              value={newAutoPrompt}
              onChangeText={setNewAutoPrompt}
              placeholder="Prompt delivered to Bot when triggered..."
              multiline
              heightPreset={56}
            />
            <ActionButton
              testID="pony-auto-create-btn"
              theme={theme}
              label="Create Automation"
              variant="primary"
              disabled={!newAutoName.trim() || !newAutoPrompt.trim()}
              onPress={handleCreateAutomation}
            />
          </View>
        )}

        {automations.map((rule) => (
          <AutomationRow
            key={rule.id}
            theme={theme}
            rule={rule}
            onRunNow={handleRunNow}
            onDelete={handleDeleteAutomation}
          />
        ))}

        {recentRuns.length > 0 && (
          <View style={styles.dividerTopGap4}>
            <Text style={styles.mutedXsBold}>RECENT RUNS</Text>
            {recentRuns.slice(0, 8).map((r) => (
              <Text key={r.id} style={styles.mutedXs}>
                [{r.status}] {r.startedAt.slice(0, 19).replace("T", " ")} — {r.summary}
              </Text>
            ))}
          </View>
        )}
      </Card>
    </View>
  );
}
