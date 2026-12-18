import { z } from "zod";

/**
 * Reserved multi-user / team attribution model (Day-1 foundation for shared VM/Bot/Memory).
 */
export const ActorKindSchema = z.enum(["owner", "teammate", "external", "automation", "agent"]);
export type ActorKind = z.infer<typeof ActorKindSchema>;

export const ActorPrincipalSchema = z.object({
  kind: ActorKindSchema,
  id: z.string().min(1),
  displayName: z.string().min(1),
  /** Optional provider or channel tag, e.g. "claude", "codex", "antigravity". */
  source: z.string().optional(),
});
export type ActorPrincipal = z.infer<typeof ActorPrincipalSchema>;

export const DEFAULT_OWNER_ACTOR: ActorPrincipal = {
  kind: "owner",
  id: "owner",
  displayName: "Owner",
};

/**
 * Reserved execution host reference for future multi-host / team shared VM routing.
 */
export const ExecutionHostKindSchema = z.enum(["local", "connected-host", "remote-vm"]);
export type ExecutionHostKind = z.infer<typeof ExecutionHostKindSchema>;

export const ExecutionHostRefSchema = z.object({
  kind: ExecutionHostKindSchema.default("local"),
  hostId: z.string().default("local"),
  label: z.string().optional(),
});
export type ExecutionHostRef = z.infer<typeof ExecutionHostRefSchema>;

/**
 * Four-tier cross-agent shared memory hierarchy:
 * team (reserved) -> global -> project -> bot
 */
export const MemoryScopeKindSchema = z.enum(["team", "global", "project", "bot"]);
export type MemoryScopeKind = z.infer<typeof MemoryScopeKindSchema>;

export const MainAssistantEngineSchema = z.enum(["claude", "antigravity", "codex"]);
export type MainAssistantEngine = z.infer<typeof MainAssistantEngineSchema>;

export const PonyUserContextSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  teamId: z.string(),
  authenticated: z.boolean(),
  accountUrl: z.string().nullable(),
  logoutUrl: z.string().nullable(),
});
export type PonyUserContext = z.infer<typeof PonyUserContextSchema>;

export const TeamSharedBotSchema = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  provider: z.string(),
  publishedBy: z.string(),
  exportedAt: z.string(),
  snapshot: z.lazy(() => BotPackageSnapshotSchema),
});
export type TeamSharedBot = z.infer<typeof TeamSharedBotSchema>;

export const MemoryFactKindSchema = z.enum(["rule", "preference", "decision", "lesson", "fact"]);
export type MemoryFactKind = z.infer<typeof MemoryFactKindSchema>;

export const RepoSyncStrategySchema = z.enum(["reference", "merge", "separate"]);
export type RepoSyncStrategy = z.infer<typeof RepoSyncStrategySchema>;

export const MemoryEntrySchema = z.object({
  id: z.string(),
  scopeKind: MemoryScopeKindSchema,
  /** "default" for global/team, normalized repo root path for project, botId for bot. */
  scopeId: z.string(),
  date: z.string(),
  kind: MemoryFactKindSchema,
  text: z.string(),
  source: z.string(),
  actor: ActorPrincipalSchema,
  /** Relative topic file if demoted, null when in MEMORY.md index. */
  topic: z.string().nullable(),
  readonly: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const MemoryAuditRecordSchema = z.object({
  id: z.string(),
  scopeKind: MemoryScopeKindSchema,
  scopeId: z.string(),
  action: z.enum([
    "remember",
    "forget",
    "drop_restored",
    "readd_blocked",
    "status_migrated",
    "tidy_merge",
    "tidy_retire",
    "tidy_demote",
    "undo",
    "sync_edit",
  ]),
  summary: z.string(),
  beforeText: z.string().nullable(),
  afterText: z.string().nullable(),
  actor: ActorPrincipalSchema,
  undoable: z.boolean(),
  undone: z.boolean(),
  createdAt: z.string(),
});
export type MemoryAuditRecord = z.infer<typeof MemoryAuditRecordSchema>;

export const BotRecordSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  homePath: z.string(),
  /** Optional default project root path this bot works on (code stays in project/worktree, not home). */
  projectPath: z.string().nullable(),
  /** Paseo workspace ID hosting the bot's Home Chat, if created. */
  workspaceId: z.string().nullable(),
  /** Persistent Home Chat agent ID in Paseo, if created. */
  agentId: z.string().nullable(),
  host: ExecutionHostRefSchema,
  /** Reserved for future live team sharing grants without schema migration. */
  teamSharePolicy: z
    .object({
      enabled: z.boolean().default(false),
      visibility: z.enum(["private", "team_readonly", "team_collaborative"]).default("private"),
    })
    .default({ enabled: false, visibility: "private" }),
  createdBy: ActorPrincipalSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BotRecord = z.infer<typeof BotRecordSchema>;

export const WorkItemStateSchema = z.enum([
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
]);
export type WorkItemState = z.infer<typeof WorkItemStateSchema>;

export const WorkItemLinkSchema = z.object({
  kind: z.enum(["dispatch", "pr", "url", "file", "automation"]),
  label: z.string(),
  target: z.string(),
});
export type WorkItemLink = z.infer<typeof WorkItemLinkSchema>;

export const WorkItemDecisionAskSchema = z.object({
  question: z.string(),
  options: z.array(z.string()).min(1),
  recommended: z.string().optional(),
  selected: z.string().optional(),
});
export type WorkItemDecisionAsk = z.infer<typeof WorkItemDecisionAskSchema>;

export const BotWorkItemSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  botId: z.string().nullable(),
  projectPath: z.string().nullable(),
  title: z.string(),
  notes: z.string(),
  state: WorkItemStateSchema,
  version: z.number().int().positive(),
  links: z.array(WorkItemLinkSchema),
  ask: WorkItemDecisionAskSchema.nullable(),
  dueAt: z.string().nullable(),
  snoozeUntil: z.string().nullable(),
  actor: ActorPrincipalSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  closedAt: z.string().nullable(),
});
export type BotWorkItem = z.infer<typeof BotWorkItemSchema>;

export const AutomationKindSchema = z.enum(["cron", "interval", "once", "look_around"]);
export type AutomationKind = z.infer<typeof AutomationKindSchema>;

export const AutomationRuleSchema = z.object({
  id: z.string(),
  botId: z.string(),
  name: z.string(),
  kind: AutomationKindSchema,
  /** 5-field cron expression when kind === "cron" or "look_around". */
  cron: z.string().nullable(),
  /** Interval minutes when kind === "interval". */
  intervalMinutes: z.number().int().positive().nullable(),
  /** Deadline ISO timestamp when kind === "once". */
  deadlineAt: z.string().nullable(),
  /** Optional zero-token shell precheck command; non-zero exit skips invoking the LLM. */
  precheckCommand: z.string().nullable(),
  prompt: z.string(),
  readOnly: z.boolean().default(false),
  enabled: z.boolean().default(true),
  /** Linked work item ID; closing the item automatically pauses/deletes once-wait automations. */
  linkedItemId: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  lastStatus: z
    .enum(["idle", "running", "completed", "skipped_precheck", "failed"])
    .default("idle"),
  lastError: z.string().nullable(),
  actor: ActorPrincipalSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AutomationRule = z.infer<typeof AutomationRuleSchema>;

export const AutomationRunSchema = z.object({
  id: z.string(),
  automationId: z.string(),
  botId: z.string(),
  status: z.enum(["running", "completed", "skipped_precheck", "failed"]),
  summary: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type AutomationRun = z.infer<typeof AutomationRunSchema>;

/**
 * Safe static snapshot package (Orca Share-a-Copy paradigm):
 * Never exports live MEMORY.md, chat logs, secrets, or credentials.
 */
export const BotPackageSnapshotSchema = z.object({
  formatVersion: z.literal(1),
  exportedAt: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  soulMarkdown: z.string(),
  topics: z.array(z.object({ name: z.string(), content: z.string() })),
  skills: z.array(z.object({ name: z.string(), description: z.string(), body: z.string() })),
  /** Always imported paused by default so importing a package never executes code unexpectedly. */
  automations: z.array(
    z.object({
      name: z.string(),
      kind: AutomationKindSchema,
      cron: z.string().nullable(),
      intervalMinutes: z.number().int().positive().nullable(),
      precheckCommand: z.string().nullable(),
      prompt: z.string(),
      readOnly: z.boolean(),
    }),
  ),
});
export type BotPackageSnapshot = z.infer<typeof BotPackageSnapshotSchema>;

export const MemoryTidyUpOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("merge"),
    keepLine: z.string(),
    dropLines: z.array(z.string()).min(1),
    reason: z.string().optional(),
  }),
  z.object({
    op: z.literal("retire"),
    line: z.string(),
    reason: z.enum(["stale", "done", "wrong", "not-a-lesson"]),
  }),
  z.object({
    op: z.literal("demote"),
    lines: z.array(z.string()).min(1),
    topic: z.string().min(1),
    summaryLine: z.string().optional(),
  }),
]);
export type MemoryTidyUpOp = z.infer<typeof MemoryTidyUpOpSchema>;

export const PonyRealtimeEventSchema = z.object({
  kind: z.enum(["memory", "bot", "item", "automation", "settings"]),
  action: z.string(),
  scopeId: z.string().optional(),
  timestamp: z.string(),
});
export type PonyRealtimeEvent = z.infer<typeof PonyRealtimeEventSchema>;
