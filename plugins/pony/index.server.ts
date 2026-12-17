import os from "node:os";
import path from "node:path";
import type { PluginServerContribution } from "@getpaseo/plugin/server";
import type { PonyRealtimeEvent } from "./shared/contracts.js";
import { ponyEventsSubscription, ponyRpc } from "./shared/rpc.js";
import {
  DEFAULT_PONY_SETTINGS,
  normalizeProjectKey,
  ponySettingsDefinition,
  resolveProjectSyncStrategy,
  type PonySettingsValues,
} from "./shared/settings.js";
import { PonyAutomationScheduler } from "./server/automation/scheduler.js";
import { PonyBotManager } from "./server/bots/manager.js";
import { registerPonyLifecycleHooks } from "./server/delivery/tools-and-hooks.js";
import { PonyMemoryEngine } from "./server/memory/engine.js";
import { PonyDatabase } from "./server/storage/db.js";
import { LocalBotHomeFilesystem } from "./server/storage/home-fs.js";

function resolveInitialDataDirectory(configured: string): string {
  const trimmed = configured.trim();
  if (trimmed.length > 0) {
    return trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : path.resolve(trimmed);
  }
  const envDir = process.env.PONY_DATA_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  return path.join(os.homedir(), ".pony");
}

const contribute: PluginServerContribution = (server) => {
  const settingsHandle = server.registerSettings(ponySettingsDefinition);
  let baseSettings: PonySettingsValues = { ...DEFAULT_PONY_SETTINGS };

  const fs = new LocalBotHomeFilesystem();
  const initialDataDir = resolveInitialDataDirectory(baseSettings.dataDirectory);
  const db = new PonyDatabase(path.join(initialDataDir, "pony.db"));

  const getEffectiveSettings = (): PonySettingsValues => {
    const dbOverrides = db.listProjectOverrides();
    return {
      ...baseSettings,
      projectOverrides: {
        ...baseSettings.projectOverrides,
        ...dbOverrides,
      },
    };
  };

  // Realtime event fan-out for subscribed UI clients
  const subscribers = new Set<(event: PonyRealtimeEvent) => Promise<void>>();
  const emitEvent = (event: PonyRealtimeEvent) => {
    for (const push of subscribers) {
      void push(event).catch(() => undefined);
    }
  };

  const memory = new PonyMemoryEngine(db, fs, getEffectiveSettings, (action, scopeId) => {
    emitEvent({ kind: "memory", action, scopeId, timestamp: new Date().toISOString() });
  });

  const bots = new PonyBotManager(db, fs, memory, getEffectiveSettings, (kind, action, id) => {
    emitEvent({
      kind,
      action,
      scopeId: id,
      timestamp: new Date().toISOString(),
    });
  });

  const scheduler = new PonyAutomationScheduler(
    db,
    bots,
    memory,
    () => server.paseo,
    server.notifications,
    getEffectiveSettings,
    (action, id) => {
      emitEvent({ kind: "automation", action, scopeId: id, timestamp: new Date().toISOString() });
    },
  );

  // Sync live Paseo plugin settings into memory
  const offSettings = settingsHandle.subscribe((state) => {
    if (state.status === "ready") {
      baseSettings = state.values;
      emitEvent({ kind: "settings", action: "updated", timestamp: new Date().toISOString() });
    }
  });
  void settingsHandle
    .read()
    .then((state) => {
      if (state.status === "ready") {
        baseSettings = state.values;
      }
      return memory.ensureGlobalInitialized();
    })
    .catch(() => undefined);

  // --- RPC Handlers ---
  server.handle(ponyRpc.getOverview, async () => {
    await memory.ensureGlobalInitialized();
    return {
      dataDirectory: memory.resolveDataDirectory(),
      settings: getEffectiveSettings(),
      counts: db.getCounts(),
      bots: db.listBots(),
    };
  });

  server.handle(ponyRpc.listMemories, async (input) => {
    const scopeKind = input.scopeKind;
    const scopeId =
      scopeKind === "project" && input.scopeId
        ? normalizeProjectKey(input.scopeId)
        : (input.scopeId ?? (scopeKind ? "default" : undefined));

    let markdownPreview: string | null = null;
    if (scopeKind && scopeId) {
      await memory.syncFromDisk(scopeKind, scopeId);
      markdownPreview = await memory.readRawMarkdown(scopeKind, scopeId);
    }

    const entries = input.query?.trim()
      ? db.searchMemories({
          query: input.query,
          scopes: scopeKind && scopeId ? [{ scopeKind, scopeId }] : undefined,
          limit: input.limit ?? 100,
        })
      : db.listMemories({
          scopeKind,
          scopeId,
          limit: input.limit ?? 100,
        });

    return { entries, markdownPreview };
  });

  server.handle(ponyRpc.rememberMemory, async (input) => {
    return memory.remember({
      scopeKind: input.scopeKind,
      scopeId: input.scopeId,
      kind: input.kind,
      text: input.text,
      source: input.source,
      topic: input.topic ?? null,
    });
  });

  server.handle(ponyRpc.forgetMemory, async (input) => {
    return memory.forget({
      id: input.id,
      reason: input.reason,
    });
  });

  server.handle(ponyRpc.listMemoryAudit, async (input) => {
    const scopeId =
      input.scopeKind === "project" && input.scopeId
        ? normalizeProjectKey(input.scopeId)
        : input.scopeId;
    return {
      records: db.listAudit({
        scopeKind: input.scopeKind,
        scopeId,
        limit: input.limit ?? 50,
      }),
    };
  });

  server.handle(ponyRpc.undoMemoryAudit, async (input) => {
    return memory.undoAudit(input.auditId);
  });

  server.handle(ponyRpc.runMemoryTidyUp, async (input) => {
    const scopeId =
      input.scopeKind === "project" ? normalizeProjectKey(input.scopeId) : input.scopeId;
    if (input.useBackgroundAgent && input.scopeKind !== "team") {
      return scheduler.runBackgroundAgentTidyUp({
        scopeKind: input.scopeKind,
        scopeId,
      });
    }
    return memory.runTidyUp({
      scopeKind: input.scopeKind,
      scopeId,
    });
  });

  server.handle(ponyRpc.syncProjectInstructions, async (input) => {
    return memory.syncProjectRepo(input.projectPath, input.strategy);
  });

  server.handle(ponyRpc.setProjectMemoryOverride, async (input) => {
    const projectPath = normalizeProjectKey(input.projectPath);
    db.setProjectOverride({
      projectPath,
      enabled: input.enabled,
      repoSyncStrategy: input.repoSyncStrategy,
    });
    const effective = getEffectiveSettings();
    const strategy = resolveProjectSyncStrategy(effective, projectPath);
    emitEvent({
      kind: "settings",
      action: "project_override",
      scopeId: projectPath,
      timestamp: new Date().toISOString(),
    });
    return {
      projectPath,
      enabled: input.enabled,
      repoSyncStrategy: strategy,
    };
  });

  server.handle(ponyRpc.listBots, async () => {
    return { bots: db.listBots() };
  });

  server.handle(ponyRpc.createBot, async (input, context) => {
    const bot = await bots.createBot({
      name: input.name,
      slug: input.slug,
      provider: input.provider,
      model: input.model,
      projectPath: input.projectPath,
      soulMarkdown: input.soulMarkdown,
    });
    if (input.openChatSession) {
      const ready = await bots.ensureBotSession(context.paseo, bot.id);
      return { bot: ready.bot };
    }
    return { bot };
  });

  server.handle(ponyRpc.updateBotSoul, async (input) => {
    return bots.updateSoul(input.botId, input.soulMarkdown);
  });

  server.handle(ponyRpc.getBotDetail, async (input) => {
    return bots.getBotDetail(input.botId);
  });

  server.handle(ponyRpc.ensureBotSession, async (input, context) => {
    return bots.ensureBotSession(context.paseo, input.botId);
  });

  server.handle(ponyRpc.deleteBot, async (input) => {
    const deleted = await bots.deleteBot(input.botId, input.deleteFiles);
    return { deleted };
  });

  server.handle(ponyRpc.exportBotPackage, async (input) => {
    return bots.exportBotPackage(input.botId);
  });

  server.handle(ponyRpc.importBotPackage, async (input) => {
    return bots.importBotPackage(input.snapshot);
  });

  server.handle(ponyRpc.listItems, async (input) => {
    const projectPath = input.projectPath ? normalizeProjectKey(input.projectPath) : undefined;
    return {
      items: db.listWorkItems({
        botId: input.botId,
        projectPath,
        includeClosed: input.includeClosed,
      }),
    };
  });

  server.handle(ponyRpc.upsertItem, async (input) => {
    const item = bots.upsertWorkItem({
      id: input.id,
      expectedVersion: input.expectedVersion,
      botId: input.botId,
      projectPath: input.projectPath,
      title: input.title,
      notes: input.notes,
      state: input.state,
      links: input.links,
      ask: input.ask,
      dueAt: input.dueAt,
      snoozeUntil: input.snoozeUntil,
    });
    return { item };
  });

  server.handle(ponyRpc.closeItem, async (input) => {
    return bots.closeWorkItem({
      id: input.id,
      state: input.state,
      resolutionNote: input.resolutionNote,
    });
  });

  server.handle(ponyRpc.listAutomations, async (input) => {
    return {
      automations: db.listAutomations(input.botId),
      recentRuns: db.listRecentRuns(input.botId, 30),
    };
  });

  server.handle(ponyRpc.upsertAutomation, async (input) => {
    const automation = scheduler.upsertAutomation({
      id: input.id,
      botId: input.botId,
      name: input.name,
      kind: input.kind,
      cron: input.cron,
      intervalMinutes: input.intervalMinutes,
      deadlineAt: input.deadlineAt,
      precheckCommand: input.precheckCommand,
      prompt: input.prompt,
      readOnly: input.readOnly,
      enabled: input.enabled,
      linkedItemId: input.linkedItemId,
    });
    return { automation };
  });

  server.handle(ponyRpc.deleteAutomation, async (input) => {
    return { deleted: scheduler.deleteAutomation(input.id) };
  });

  server.handle(ponyRpc.runAutomationNow, async (input) => {
    const run = await scheduler.executeAutomation(input.id, {
      skipPrecheck: input.skipPrecheck,
    });
    return { run };
  });

  server.handle(ponyRpc.memoryAttachmentSearch, async (input) => {
    const entries = db.searchMemories({
      query: input.query,
      limit: 20,
    });
    return {
      items: entries.map((entry) => ({
        id: entry.id,
        identifier: `[${entry.scopeKind}:${entry.kind}]`,
        title: entry.text.slice(0, 80),
        subtitle: `${entry.date} · ${entry.source}${entry.topic ? ` · #${entry.topic}` : ""}`,
        url: `https://pony.local/memory/${entry.scopeKind}/${encodeURIComponent(entry.id)}`,
        text: `- ${entry.date} ${entry.kind}: ${entry.text} · from: ${entry.source}`,
        resourceType: "pony_memory",
      })),
    };
  });

  // Realtime subscription
  server.handle(ponyEventsSubscription, (_input, context) => {
    const push = (event: PonyRealtimeEvent) => context.push(event);
    subscribers.add(push);
    return () => {
      subscribers.delete(push);
    };
  });

  // Lifecycle hooks + 10 unified cross-agent tools
  const hookCleanups = registerPonyLifecycleHooks(server, {
    db,
    memory,
    bots,
    scheduler,
    getSettings: getEffectiveSettings,
  });

  scheduler.start(30_000);

  return () => {
    scheduler.stop();
    subscribers.clear();
    offSettings();
    for (const cleanup of hookCleanups) {
      cleanup();
    }
    db.close();
  };
};

export default contribute;
