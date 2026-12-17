import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  defineAgentTool,
  type AgentToolContext,
  type AgentToolDefinition,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  AutomationKindSchema,
  MemoryFactKindSchema,
  MemoryScopeKindSchema,
  WorkItemStateSchema,
  type ActorPrincipal,
  type BotRecord,
} from "../../shared/contracts.js";
import {
  isProjectMemoryEnabled,
  normalizeProjectKey,
  resolveProjectSyncStrategy,
  type PonySettingsValues,
} from "../../shared/settings.js";
import type { PonyAutomationScheduler } from "../automation/scheduler.js";
import type { PonyBotManager } from "../bots/manager.js";
import type { PonyMemoryEngine } from "../memory/engine.js";
import type { PonyDatabase } from "../storage/db.js";

/**
 * Resolves a git repository root (including main repo root for git worktrees)
 * so agents across worktrees of the same project share one Project memory layer
 * and match the per-project toggle key in Settings.
 */
function resolveGitMarkerRoot(current: string, gitMarker: string): string {
  try {
    const stat = statSync(gitMarker);
    if (stat.isDirectory() || !stat.isFile()) {
      return normalizeProjectKey(current);
    }
    const content = readFileSync(gitMarker, "utf8");
    const match = content.match(/^gitdir:\s*(.+)$/m);
    if (!match) return normalizeProjectKey(current);
    const gitDir = path.resolve(current, match[1]!.trim());
    const worktreesIdx = gitDir.lastIndexOf(`${path.sep}.git${path.sep}worktrees${path.sep}`);
    return worktreesIdx > 0
      ? normalizeProjectKey(gitDir.slice(0, worktreesIdx))
      : normalizeProjectKey(current);
  } catch {
    return normalizeProjectKey(current);
  }
}

export function resolveProjectRoot(cwd: string): string {
  const normalized = normalizeProjectKey(path.resolve(cwd));
  let current = normalized;
  for (let depth = 0; depth < 12; depth += 1) {
    const gitMarker = path.join(current, ".git");
    if (existsSync(gitMarker)) {
      return resolveGitMarkerRoot(current, gitMarker);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return normalized;
}

function resolveToolScopeId(
  scope: "team" | "global" | "project" | "bot",
  projectPath: string | null,
  fallbackCwd: string,
  bot: BotRecord | null,
): string {
  if (scope === "project") return projectPath ?? fallbackCwd;
  if (scope === "bot") return bot?.id ?? "";
  return "default";
}

function actorFromAgentContext(context: AgentToolContext): ActorPrincipal {
  return {
    kind: "agent",
    id: context.agent.id,
    displayName: context.agent.provider,
    source: context.agent.provider,
  };
}

function resolveBotForAgent(
  db: PonyDatabase,
  agent: { id: string; cwd: string; metadata: Record<string, unknown> },
): BotRecord | null {
  const metaBotId = typeof agent.metadata.ponyBotId === "string" ? agent.metadata.ponyBotId : null;
  if (metaBotId) {
    const byMeta = db.getBot(metaBotId);
    if (byMeta) return byMeta;
  }
  return db.getBotByAgentId(agent.id) ?? db.getBotByHomePath(agent.cwd);
}

function resolveProjectForAgent(
  agent: { cwd: string; metadata: Record<string, unknown> },
  bot: BotRecord | null,
): string | null {
  if (typeof agent.metadata.ponyProjectPath === "string" && agent.metadata.ponyProjectPath.trim()) {
    return normalizeProjectKey(agent.metadata.ponyProjectPath);
  }
  if (bot?.projectPath) {
    return normalizeProjectKey(bot.projectPath);
  }
  if (bot) {
    return null;
  }
  return agent.cwd ? resolveProjectRoot(agent.cwd) : null;
}

export interface PonyDeliveryDeps {
  db: PonyDatabase;
  memory: PonyMemoryEngine;
  bots: PonyBotManager;
  scheduler: PonyAutomationScheduler;
  getSettings: () => PonySettingsValues;
}

export function buildPonyAgentTools(deps: PonyDeliveryDeps): AgentToolDefinition[] {
  const { db, memory, bots, scheduler } = deps;

  return [
    defineAgentTool({
      name: "pony_memory_search",
      title: "Search Pony Shared Memory",
      description:
        "Full-text search across Pony's 4-tier shared memory (team, global, project, bot). Works across Claude Code, Codex, Antigravity, and other agents.",
      input: z.object({
        query: z.string().describe("Search query (keywords or phrase)"),
        scope: MemoryScopeKindSchema.optional().describe(
          "Optional scope filter: team, global, project, or bot",
        ),
        limit: z.number().int().min(1).max(50).optional().default(15),
      }),
      execute: async (input, context) => {
        const bot = resolveBotForAgent(db, context.agent);
        const projectPath = resolveProjectForAgent(context.agent, bot);
        const scopes: Array<{ scopeKind: "team" | "global" | "project" | "bot"; scopeId: string }> =
          [];
        const include = (kind: "team" | "global" | "project" | "bot") =>
          !input.scope || input.scope === kind;

        if (include("team")) scopes.push({ scopeKind: "team", scopeId: "default" });
        if (include("global")) scopes.push({ scopeKind: "global", scopeId: "default" });
        if (include("project") && projectPath)
          scopes.push({ scopeKind: "project", scopeId: projectPath });
        if (include("bot") && bot) scopes.push({ scopeKind: "bot", scopeId: bot.id });

        const entries = db.searchMemories({ query: input.query, scopes, limit: input.limit });
        if (entries.length === 0) {
          return { text: "No matching memory entries found.", structuredContent: { entries: [] } };
        }
        const lines = entries.map(
          (e) =>
            `[${e.id}] (${e.scopeKind}${e.topic ? `/${e.topic}` : ""}) - ${e.date} ${e.kind}: ${e.text} · from: ${e.source}`,
        );
        return { text: lines.join("\n"), structuredContent: { entries } };
      },
    }),

    defineAgentTool({
      name: "pony_memory_read",
      title: "Read Pony Memory File",
      description:
        "Read the raw Markdown index or a specific topic file from global, project, bot, or team shared memory.",
      input: z.object({
        scope: MemoryScopeKindSchema.default("project"),
        topic: z.string().optional().describe("Optional topic slug without .md extension"),
      }),
      execute: async (input, context) => {
        const bot = resolveBotForAgent(db, context.agent);
        const projectPath = resolveProjectForAgent(context.agent, bot);
        const scopeId = resolveToolScopeId(input.scope, projectPath, context.agent.cwd, bot);

        if (input.scope === "bot" && !scopeId) {
          return { text: "Current session is not bound to a Pony Bot.", isError: true };
        }
        const content = await memory.readRawMarkdown(input.scope, scopeId, input.topic);
        const topics = await memory.listTopics(input.scope, scopeId);
        return {
          text: content ?? "(empty memory file)",
          structuredContent: {
            scope: input.scope,
            scopeId,
            topic: input.topic ?? null,
            topics,
            content,
          },
        };
      },
    }),

    defineAgentTool({
      name: "pony_memory_remember",
      title: "Remember Fact in Shared Memory",
      description:
        "Save a concise, durable rule, preference, architectural decision, or lesson into Pony shared memory (global, project, or bot). Never store transient task status or secrets.",
      input: z.object({
        scope: z.enum(["global", "project", "bot"]).default("project"),
        kind: MemoryFactKindSchema.default("fact"),
        text: z.string().min(1).describe("Single concise fact (1-2 sentences, no secrets)"),
        topic: z.string().optional().describe("Optional topic file slug under memory/<topic>.md"),
      }),
      execute: async (input, context) => {
        const bot = resolveBotForAgent(db, context.agent);
        const projectPath = resolveProjectForAgent(context.agent, bot);
        const scopeId = resolveToolScopeId(input.scope, projectPath, context.agent.cwd, bot);

        if (input.scope === "bot" && !scopeId) {
          return {
            text: "Cannot write to bot scope outside a Pony Bot session; use project or global.",
            isError: true,
          };
        }

        const result = await memory.remember({
          scopeKind: input.scope,
          scopeId,
          kind: input.kind,
          text: input.text,
          actor: actorFromAgentContext(context),
          source: context.agent.provider,
          topic: input.topic ?? null,
        });
        return {
          text: result.deduplicated
            ? `Already remembered [${result.entry.id}]: ${result.entry.text}`
            : `Saved to ${input.scope} memory [${result.entry.id}]: ${result.entry.text}`,
          structuredContent: result,
        };
      },
    }),

    defineAgentTool({
      name: "pony_memory_forget",
      title: "Forget Shared Memory Entry",
      description:
        "Safely remove an outdated or wrong memory fact by ID (writes audit record + 14-day Re-add Guard tombstone). Always use this instead of manually deleting lines in MEMORY.md.",
      input: z.object({
        id: z.string().describe("Memory entry ID returned by pony_memory_search"),
        reason: z.string().optional().default("superseded"),
      }),
      execute: async (input, context) => {
        const res = await memory.forget({
          id: input.id,
          reason: input.reason,
          actor: actorFromAgentContext(context),
        });
        return {
          text: res.removed
            ? `Removed memory ${input.id} (audit: ${res.auditId ?? "none"}).`
            : `Memory entry ${input.id} not found.`,
          structuredContent: res,
        };
      },
    }),

    defineAgentTool({
      name: "pony_item_upsert",
      title: "Create or Update Pony Work Item",
      description:
        "Create or update a tracked Work Item (planned | working | waiting | needs_you | done | canceled). Pass expectedVersion when updating to prevent concurrent clobbering.",
      input: z.object({
        id: z.string().optional(),
        expectedVersion: z.number().int().positive().optional(),
        title: z.string().min(1),
        notes: z.string().optional(),
        state: WorkItemStateSchema.optional(),
        askQuestion: z
          .string()
          .optional()
          .describe("Optional decision question when state is needs_you"),
        askOptions: z.array(z.string()).optional(),
        dueAt: z.string().nullable().optional(),
      }),
      execute: async (input, context) => {
        const bot = resolveBotForAgent(db, context.agent);
        const projectPath = resolveProjectForAgent(context.agent, bot);
        const item = bots.upsertWorkItem({
          id: input.id,
          expectedVersion: input.expectedVersion,
          botId: bot?.id ?? null,
          projectPath,
          title: input.title,
          notes: input.notes,
          state: input.state,
          ask: input.askQuestion
            ? {
                question: input.askQuestion,
                options: input.askOptions ?? [],
              }
            : undefined,
          dueAt: input.dueAt,
          actor: actorFromAgentContext(context),
        });
        return {
          text: `Work item #${item.number} [${item.state}] (v${item.version}): ${item.title} (id: ${item.id})`,
          structuredContent: { item },
        };
      },
    }),

    defineAgentTool({
      name: "pony_item_list",
      title: "List Pony Work Items",
      description: "List active (or all) Pony Work Items for the current bot or project.",
      input: z.object({
        includeClosed: z.boolean().optional().default(false),
      }),
      execute: async (input, context) => {
        const bot = resolveBotForAgent(db, context.agent);
        const projectPath = resolveProjectForAgent(context.agent, bot);
        const items = db.listWorkItems({
          botId: bot?.id,
          projectPath: bot ? undefined : (projectPath ?? undefined),
          includeClosed: input.includeClosed,
        });
        if (items.length === 0) {
          return { text: "No work items found.", structuredContent: { items: [] } };
        }
        const text = items
          .map(
            (i) =>
              `#${i.number} [${i.state}] (v${i.version}, id=${i.id}) ${i.title}${i.notes ? ` — ${i.notes.slice(0, 120)}` : ""}`,
          )
          .join("\n");
        return { text, structuredContent: { items } };
      },
    }),

    defineAgentTool({
      name: "pony_item_close",
      title: "Close Pony Work Item",
      description:
        "Close a Work Item as done or canceled. Automatically records a monthly journal line and stops any linked wait automations.",
      input: z.object({
        id: z.string(),
        state: z.enum(["done", "canceled"]).optional().default("done"),
        resolutionNote: z.string().optional(),
      }),
      execute: async (input) => {
        const res = await bots.closeWorkItem({
          id: input.id,
          state: input.state,
          resolutionNote: input.resolutionNote,
        });
        return {
          text: `Closed #${res.item.number} (${res.item.state}); stopped ${res.stoppedAutomations} linked automation(s).`,
          structuredContent: res,
        };
      },
    }),

    defineAgentTool({
      name: "pony_schedule_upsert",
      title: "Create or Update Bot Automation Schedule",
      description:
        "Register a recurring cron, fixed interval, one-shot wait, or read-only look_around patrol for the current Pony Bot, with optional zero-token shell precheckCommand.",
      input: z.object({
        id: z.string().optional(),
        name: z.string().min(1),
        kind: AutomationKindSchema.default("cron"),
        cron: z.string().nullable().optional(),
        intervalMinutes: z.number().int().positive().nullable().optional(),
        deadlineAt: z.string().nullable().optional(),
        precheckCommand: z.string().nullable().optional(),
        prompt: z.string().min(1),
        readOnly: z.boolean().optional(),
        enabled: z.boolean().optional(),
        linkedItemId: z.string().nullable().optional(),
      }),
      execute: async (input, context) => {
        const bot = resolveBotForAgent(db, context.agent);
        if (!bot) {
          return {
            text: "Schedules must be created from a Pony Bot session (or in the Pony UI).",
            isError: true,
          };
        }
        const rule = scheduler.upsertAutomation({
          ...input,
          botId: bot.id,
          actor: actorFromAgentContext(context),
        });
        return {
          text: `Saved automation "${rule.name}" (${rule.kind}, id=${rule.id}, nextRun=${rule.nextRunAt ?? "paused"}).`,
          structuredContent: { automation: rule },
        };
      },
    }),

    defineAgentTool({
      name: "pony_schedule_list",
      title: "List Bot Automations",
      description:
        "List scheduled automations for the current Pony Bot (or all bots if not in a bot session).",
      input: z.object({}),
      execute: async (_input, context) => {
        const bot = resolveBotForAgent(db, context.agent);
        const automations = db.listAutomations(bot?.id);
        if (automations.length === 0) {
          return { text: "No automations configured.", structuredContent: { automations: [] } };
        }
        const lines = automations.map(
          (a) =>
            `[${a.id}] ${a.enabled ? "ON" : "PAUSED"} (${a.kind}) ${a.name} — next: ${a.nextRunAt ?? "none"}`,
        );
        return { text: lines.join("\n"), structuredContent: { automations } };
      },
    }),

    defineAgentTool({
      name: "pony_schedule_delete",
      title: "Delete Bot Automation",
      description: "Delete a scheduled automation by ID.",
      input: z.object({
        id: z.string(),
      }),
      execute: async (input) => {
        const deleted = scheduler.deleteAutomation(input.id);
        return {
          text: deleted ? `Deleted automation ${input.id}.` : `Automation ${input.id} not found.`,
          structuredContent: { deleted },
        };
      },
    }),
  ];
}

export function registerPonyLifecycleHooks(
  server: PluginServerContext,
  deps: PonyDeliveryDeps,
): Array<() => void> {
  const tools = buildPonyAgentTools(deps);
  const { db, memory, bots, getSettings } = deps;

  const offOpenBefore = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose === "history" || request.labels.ponyInternal === "tidy-up") {
      return;
    }

    const bot = resolveBotForAgent(db, {
      id: request.agentId,
      cwd: request.cwd,
      metadata: {
        ...request.metadata,
        ...(request.labels.ponyBotId ? { ponyBotId: request.labels.ponyBotId } : {}),
      },
    });

    const projectPath = resolveProjectForAgent(
      { cwd: request.cwd, metadata: request.metadata },
      bot,
    );

    const settings = getSettings();
    if (!bot && !isProjectMemoryEnabled(settings, projectPath)) {
      return;
    }

    // Best-effort non-destructive repo sync (AGENTS.md / CLAUDE.md) for regular project workspaces
    if (!bot && projectPath && resolveProjectSyncStrategy(settings, projectPath) !== "separate") {
      await memory.syncProjectRepo(projectPath).catch(() => undefined);
    }

    const promptBlock = bot
      ? await bots.buildBotPreamble(bot)
      : await memory.buildAgentMemoryInjection({
          projectPath,
          botId: null,
          provider: request.provider,
        });

    const nextAppend = [...(request.appendSystemPrompt ?? [])];
    if (promptBlock && request.capabilities.appendSystemPrompt) {
      nextAppend.push(promptBlock);
    }

    const nextTools = [...request.tools];
    if (request.capabilities.tools) {
      const disabled = new Set(request.capabilities.disabledTools);
      const existingNames = new Set(nextTools.map((t) => t.name));
      for (const tool of tools) {
        if (!disabled.has(tool.name) && !existingNames.has(tool.name)) {
          nextTools.push(tool);
        }
      }
    }

    const globalPaths = memory.resolveScopePaths("global", "default");
    const nextEnv: Record<string, string> = {
      ...request.env,
      PONY_DATA_DIR: memory.resolveDataDirectory(),
      PONY_SHARED_MEMORY_FILE: globalPaths.memoryFile,
    };

    return {
      ...request,
      appendSystemPrompt: nextAppend,
      tools: nextTools,
      env: nextEnv,
    };
  });

  const offTurnAfter = server.addHook("agent.turn.after", async (event, context) => {
    if (event.agent.background) {
      return;
    }

    const bot = resolveBotForAgent(db, event.agent);
    const projectPath = resolveProjectForAgent(event.agent, bot);
    const settings = getSettings();

    if (!bot && !isProjectMemoryEnabled(settings, projectPath)) {
      return;
    }

    let ownerPrompt: string | undefined;
    if (event.turnId) {
      const timeline = await context.paseo.agents
        .ref(event.agent.id)
        .timeline.refetch({ direction: "tail", limit: 6, wholeTurns: true })
        .catch(() => null);
      for (const row of timeline?.entries ?? []) {
        const item = row.item;
        if (
          item &&
          typeof item === "object" &&
          "type" in item &&
          item.type === "user_message" &&
          "text" in item &&
          typeof item.text === "string"
        ) {
          ownerPrompt = item.text;
        }
      }
    }

    const actor: ActorPrincipal = {
      kind: "agent",
      id: event.agent.id,
      displayName: event.agent.provider,
      source: event.agent.provider,
    };

    await memory
      .enforceTurnEndGuardrails({
        scopeKind: "global",
        scopeId: "default",
        sourceLabel: event.agent.provider,
        actor,
        ownerPrompt,
      })
      .catch(() => undefined);

    if (projectPath) {
      await memory
        .enforceTurnEndGuardrails({
          scopeKind: "project",
          scopeId: projectPath,
          sourceLabel: event.agent.provider,
          actor,
          ownerPrompt,
        })
        .catch(() => undefined);
    }

    if (bot) {
      await memory
        .enforceTurnEndGuardrails({
          scopeKind: "bot",
          scopeId: bot.id,
          sourceLabel: event.agent.provider,
          actor,
          ownerPrompt,
        })
        .catch(() => undefined);
    }
  });

  return [offOpenBefore, offTurnAfter];
}
