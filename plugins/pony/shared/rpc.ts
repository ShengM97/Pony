import {
  defineRpc,
  defineSubscription,
  PluginAttachmentSearchPayloadSchema,
} from "@getpaseo/plugin";
import { z } from "zod";
import {
  AutomationKindSchema,
  AutomationRuleSchema,
  AutomationRunSchema,
  BotPackageSnapshotSchema,
  BotRecordSchema,
  BotWorkItemSchema,
  MainAssistantEngineSchema,
  MemoryAuditRecordSchema,
  MemoryEntrySchema,
  MemoryFactKindSchema,
  MemoryScopeKindSchema,
  PonyRealtimeEventSchema,
  PonyUserContextSchema,
  RepoSyncStrategySchema,
  TeamSharedBotSchema,
  WorkItemDecisionAskSchema,
  WorkItemLinkSchema,
  WorkItemStateSchema,
} from "./contracts.js";
import { PonySettingsSchema } from "./settings.js";

export const ponyRpc = {
  getOverview: defineRpc({
    name: "pony.overview.get",
    input: z.object({}),
    output: z.object({
      dataDirectory: z.string(),
      settings: PonySettingsSchema,
      counts: z.object({
        bots: z.number(),
        memories: z.number(),
        openItems: z.number(),
        enabledAutomations: z.number(),
      }),
      bots: z.array(BotRecordSchema),
    }),
  }),

  // --- Shared Memory ---
  listMemories: defineRpc({
    name: "pony.memory.list",
    input: z.object({
      scopeKind: MemoryScopeKindSchema.optional(),
      scopeId: z.string().optional(),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    output: z.object({
      entries: z.array(MemoryEntrySchema),
      markdownPreview: z.string().nullable(),
    }),
  }),

  rememberMemory: defineRpc({
    name: "pony.memory.remember",
    input: z.object({
      scopeKind: MemoryScopeKindSchema,
      scopeId: z.string().default("default"),
      kind: MemoryFactKindSchema.default("fact"),
      text: z.string().min(1),
      source: z.string().optional(),
      topic: z.string().nullable().optional(),
    }),
    output: z.object({
      entry: MemoryEntrySchema,
      deduplicated: z.boolean(),
    }),
  }),

  forgetMemory: defineRpc({
    name: "pony.memory.forget",
    input: z.object({
      id: z.string(),
      reason: z.string().optional(),
    }),
    output: z.object({
      removed: z.boolean(),
      auditId: z.string().nullable(),
    }),
  }),

  listMemoryAudit: defineRpc({
    name: "pony.memory.audit.list",
    input: z.object({
      scopeKind: MemoryScopeKindSchema.optional(),
      scopeId: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    output: z.object({
      records: z.array(MemoryAuditRecordSchema),
    }),
  }),

  undoMemoryAudit: defineRpc({
    name: "pony.memory.audit.undo",
    input: z.object({
      auditId: z.string(),
    }),
    output: z.object({
      undone: z.boolean(),
      message: z.string(),
    }),
  }),

  runMemoryTidyUp: defineRpc({
    name: "pony.memory.tidy_up",
    input: z.object({
      scopeKind: MemoryScopeKindSchema,
      scopeId: z.string().default("default"),
      useBackgroundAgent: z.boolean().default(false),
    }),
    output: z.object({
      migratedStatusCount: z.number(),
      appliedOpsCount: z.number(),
      skippedOpsCount: z.number(),
      summary: z.string(),
    }),
  }),

  syncProjectInstructions: defineRpc({
    name: "pony.memory.project_sync",
    input: z.object({
      projectPath: z.string().min(1),
      strategy: RepoSyncStrategySchema.optional(),
    }),
    output: z.object({
      strategy: RepoSyncStrategySchema,
      memoryPath: z.string(),
      updatedFiles: z.array(z.string()),
      preservedUserFiles: z.array(z.string()),
    }),
  }),

  setProjectMemoryOverride: defineRpc({
    name: "pony.settings.set_project_override",
    input: z.object({
      projectPath: z.string().min(1),
      enabled: z.boolean(),
      repoSyncStrategy: RepoSyncStrategySchema.optional(),
    }),
    output: z.object({
      projectPath: z.string(),
      enabled: z.boolean(),
      repoSyncStrategy: RepoSyncStrategySchema,
    }),
  }),

  // --- Bots ---
  listBots: defineRpc({
    name: "pony.bots.list",
    input: z.object({}),
    output: z.object({
      bots: z.array(BotRecordSchema),
    }),
  }),

  createBot: defineRpc({
    name: "pony.bots.create",
    input: z.object({
      name: z.string().min(1).max(64),
      slug: z.string().optional(),
      provider: z.string().default("claude"),
      model: z.string().nullable().optional(),
      projectPath: z.string().nullable().optional(),
      soulMarkdown: z.string().optional(),
      openChatSession: z.boolean().default(false),
    }),
    output: z.object({
      bot: BotRecordSchema,
    }),
  }),

  updateBotSoul: defineRpc({
    name: "pony.bots.soul.update",
    input: z.object({
      botId: z.string(),
      soulMarkdown: z.string(),
    }),
    output: z.object({
      bot: BotRecordSchema,
      soulMarkdown: z.string(),
    }),
  }),

  getBotDetail: defineRpc({
    name: "pony.bots.detail",
    input: z.object({
      botId: z.string(),
    }),
    output: z.object({
      bot: BotRecordSchema,
      soulMarkdown: z.string(),
      memoryMarkdown: z.string(),
      topics: z.array(z.string()),
      journals: z.array(z.string()),
    }),
  }),

  ensureBotSession: defineRpc({
    name: "pony.bots.ensure_session",
    input: z.object({
      botId: z.string(),
    }),
    output: z.object({
      bot: BotRecordSchema,
      workspaceId: z.string(),
      agentId: z.string(),
    }),
  }),

  deleteBot: defineRpc({
    name: "pony.bots.delete",
    input: z.object({
      botId: z.string(),
      deleteFiles: z.boolean().default(false),
    }),
    output: z.object({
      deleted: z.boolean(),
    }),
  }),

  exportBotPackage: defineRpc({
    name: "pony.bots.package.export",
    input: z.object({
      botId: z.string(),
    }),
    output: z.object({
      snapshot: BotPackageSnapshotSchema,
      warnings: z.array(z.string()),
    }),
  }),

  importBotPackage: defineRpc({
    name: "pony.bots.package.import",
    input: z.object({
      snapshot: BotPackageSnapshotSchema,
    }),
    output: z.object({
      bot: BotRecordSchema,
      importedAutomations: z.number(),
    }),
  }),

  // --- Work Items ---
  listItems: defineRpc({
    name: "pony.items.list",
    input: z.object({
      botId: z.string().optional(),
      projectPath: z.string().optional(),
      includeClosed: z.boolean().default(false),
    }),
    output: z.object({
      items: z.array(BotWorkItemSchema),
    }),
  }),

  upsertItem: defineRpc({
    name: "pony.items.upsert",
    input: z.object({
      id: z.string().optional(),
      expectedVersion: z.number().int().positive().optional(),
      botId: z.string().nullable().optional(),
      projectPath: z.string().nullable().optional(),
      title: z.string().min(1),
      notes: z.string().default(""),
      state: WorkItemStateSchema.default("planned"),
      links: z.array(WorkItemLinkSchema).default([]),
      ask: WorkItemDecisionAskSchema.nullable().optional(),
      dueAt: z.string().nullable().optional(),
      snoozeUntil: z.string().nullable().optional(),
    }),
    output: z.object({
      item: BotWorkItemSchema,
    }),
  }),

  closeItem: defineRpc({
    name: "pony.items.close",
    input: z.object({
      id: z.string(),
      state: z.enum(["done", "canceled"]).default("done"),
      resolutionNote: z.string().optional(),
    }),
    output: z.object({
      item: BotWorkItemSchema,
      journalPath: z.string().nullable(),
      stoppedAutomations: z.number(),
    }),
  }),

  // --- Automations ---
  listAutomations: defineRpc({
    name: "pony.automations.list",
    input: z.object({
      botId: z.string().optional(),
    }),
    output: z.object({
      automations: z.array(AutomationRuleSchema),
      recentRuns: z.array(AutomationRunSchema),
    }),
  }),

  upsertAutomation: defineRpc({
    name: "pony.automations.upsert",
    input: z.object({
      id: z.string().optional(),
      botId: z.string(),
      name: z.string().min(1),
      kind: AutomationKindSchema.default("cron"),
      cron: z.string().nullable().optional(),
      intervalMinutes: z.number().int().positive().nullable().optional(),
      deadlineAt: z.string().nullable().optional(),
      precheckCommand: z.string().nullable().optional(),
      prompt: z.string().min(1),
      readOnly: z.boolean().default(false),
      enabled: z.boolean().default(true),
      linkedItemId: z.string().nullable().optional(),
    }),
    output: z.object({
      automation: AutomationRuleSchema,
    }),
  }),

  deleteAutomation: defineRpc({
    name: "pony.automations.delete",
    input: z.object({
      id: z.string(),
    }),
    output: z.object({
      deleted: z.boolean(),
    }),
  }),

  runAutomationNow: defineRpc({
    name: "pony.automations.run_now",
    input: z.object({
      id: z.string(),
      skipPrecheck: z.boolean().default(true),
    }),
    output: z.object({
      run: AutomationRunSchema,
    }),
  }),

  memoryAttachmentSearch: defineRpc({
    name: "pony.memory.attachments.search",
    input: z.object({
      query: z.string().default(""),
    }),
    output: PluginAttachmentSearchPayloadSchema,
  }),

  // --- Consumer Main Assistant & Multi-Tenant Session Context ---
  getSessionContext: defineRpc({
    name: "pony.session.context",
    input: z.object({}),
    output: z.object({
      consumerMode: z.boolean(),
      user: PonyUserContextSchema,
      teamMemoryPath: z.string().nullable(),
      teamMemoryReadOnly: z.boolean(),
      mainAssistantEngine: MainAssistantEngineSchema,
      mainBot: BotRecordSchema.nullable(),
    }),
  }),

  ensureMainAssistant: defineRpc({
    name: "pony.assistant.ensure",
    input: z.object({
      engine: MainAssistantEngineSchema.optional(),
      resetSession: z.boolean().default(false),
    }),
    output: z.object({
      bot: BotRecordSchema,
      workspaceId: z.string(),
      agentId: z.string(),
      engine: MainAssistantEngineSchema,
    }),
  }),

  setMainAssistantEngine: defineRpc({
    name: "pony.assistant.set_engine",
    input: z.object({
      engine: MainAssistantEngineSchema,
    }),
    output: z.object({
      engine: MainAssistantEngineSchema,
      bot: BotRecordSchema,
    }),
  }),

  // --- Team Shared Bot Catalog (persisted in mounted team volume) ---
  listTeamBots: defineRpc({
    name: "pony.team.bots.list",
    input: z.object({}),
    output: z.object({
      teamId: z.string(),
      teamBotsDir: z.string().nullable(),
      bots: z.array(TeamSharedBotSchema),
    }),
  }),

  publishBotToTeam: defineRpc({
    name: "pony.team.bots.publish",
    input: z.object({
      botId: z.string(),
    }),
    output: z.object({
      published: TeamSharedBotSchema,
      warnings: z.array(z.string()),
    }),
  }),

  installTeamBot: defineRpc({
    name: "pony.team.bots.install",
    input: z.object({
      slug: z.string().min(1),
    }),
    output: z.object({
      bot: BotRecordSchema,
      importedAutomations: z.number(),
    }),
  }),
};

export const ponyEventsSubscription = defineSubscription({
  name: "pony.events",
  input: z.object({}),
  event: PonyRealtimeEventSchema,
});
