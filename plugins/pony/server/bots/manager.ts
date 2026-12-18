import crypto from "node:crypto";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type {
  ActorPrincipal,
  BotPackageSnapshot,
  BotRecord,
  BotWorkItem,
  MainAssistantEngine,
  TeamSharedBot,
  WorkItemDecisionAsk,
  WorkItemLink,
  WorkItemState,
} from "../../shared/contracts.js";
import { DEFAULT_OWNER_ACTOR, TeamSharedBotSchema } from "../../shared/contracts.js";
import { containsSecret, redactSecrets } from "../../shared/memory-lines.js";
import { normalizeProjectKey, type PonySettingsValues } from "../../shared/settings.js";
import type { PonyMemoryEngine } from "../memory/engine.js";
import type { PonyDatabase } from "../storage/db.js";
import type { BotHomeFilesystem } from "../storage/home-fs.js";

const SLUG_SAFE_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MAIN_ASSISTANT_SLUG = "main-assistant";

function defaultMainAssistantSoul(userName: string): string {
  return [
    "# 小马主助理 (Pony Main Assistant)",
    "",
    `你是 ${userName} 的专属智能助理，运行在用户独立隔离的个人云端容器环境中。`,
    "",
    "## 沟通风格（面向大众，去程序员化）",
    "- 用清晰、自然、通俗的中文回复，默认不向用户暴露 Git、Diff、终端命令或底层报错细节。",
    "- 用户想装任何软件、Python/Node 工具、命令行程序或配置环境时，直接由你在容器内通过 shell（支持无密 sudo）主动安装并验证好，再告诉用户「已装好可以使用」，不要让用户自己敲命令。",
    "",
    "## 核心能力",
    "- 跨引擎共享记忆：用 `pony_memory_remember` / `pony_memory_search` / `pony_memory_forget` 记住用户偏好、重要事实与团队共享规范；无论用户切换到 Claude、Antigravity 还是 Codex，记忆完全互通。",
    "- 任务与提醒：用 `pony_item_upsert` 管理待办与决策，用 `pony_schedule_upsert` 帮用户设置定时提醒或巡检。",
    "- 团队协作：参考 Team Shared Memory 与团队共享助理库，绝不向任何记忆或导出包中写入密码、Token 或 API Key。",
    "",
  ].join("\n");
}

export function slugifyBotName(input: string): string {
  const base = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base.length > 0 && SLUG_SAFE_RE.test(base)
    ? base
    : `bot-${crypto.randomBytes(3).toString("hex")}`;
}

export function extractSoulSummary(soulMarkdown: string): string {
  const lines = soulMarkdown.split(/\r?\n/);
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("<!--")) continue;
    return trimmed.slice(0, 180);
  }
  return "Autonomous Pony bot";
}

function defaultSoulMarkdown(name: string): string {
  return [
    `# ${name}`,
    "",
    "You are an autonomous engineering bot running inside Pony.",
    "",
    "## Role & Working Style",
    "- Keep durable lessons and decisions concise in shared memory via `pony_memory_remember`.",
    "- Track multi-step tasks and decisions with `pony_item_upsert` instead of polluting `MEMORY.md`.",
    "- Delegate repository code edits to dedicated project workspaces/worktrees rather than cloning repos into your Bot Home.",
    "",
    "## Never",
    "- Never store secrets, API keys, or tokens inside SOUL.md or MEMORY.md.",
    "- Never delete memory rows by directly overwriting MEMORY.md; always call `pony_memory_forget`.",
    "",
  ].join("\n");
}

/**
 * Strips privileged frontmatter keys (`allowed-tools`, `hooks`, `shell`, `model`)
 * when exporting a static BotPackageSnapshot (Orca Share-a-Copy security boundary).
 */
function sanitizeSkillMarkdownForExport(
  raw: string,
  fallbackName: string,
): {
  name: string;
  description: string;
  body: string;
} {
  let name = fallbackName;
  let description = "";
  let body = raw;
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fm) {
    const header = fm[1]!;
    body = fm[2]!;
    const nameMatch = header.match(/^name:\s*(.+)$/m);
    const descMatch = header.match(/^description:\s*(.+)$/m);
    if (nameMatch) name = nameMatch[1]!.trim().replace(/^["']|["']$/g, "");
    if (descMatch) description = descMatch[1]!.trim().replace(/^["']|["']$/g, "");
  }
  return { name, description, body: redactSecrets(body.trim()) };
}

export class PonyBotManager {
  private mainAssistantInitInFlight: Promise<BotRecord> | null = null;
  private readonly ensureSessionInFlight = new Map<
    string,
    Promise<{ bot: BotRecord; workspaceId: string; agentId: string }>
  >();

  constructor(
    private readonly db: PonyDatabase,
    private readonly fs: BotHomeFilesystem,
    private readonly memory: PonyMemoryEngine,
    private readonly getSettings: () => PonySettingsValues,
    private readonly onChanged?: (kind: "bot" | "item", action: string, id?: string) => void,
  ) {}

  async createBot(input: {
    name: string;
    slug?: string;
    provider?: string;
    model?: string | null;
    projectPath?: string | null;
    soulMarkdown?: string;
    actor?: ActorPrincipal;
  }): Promise<BotRecord> {
    const name = input.name.trim();
    if (!name) throw new Error("Bot name is required.");

    let slug = slugifyBotName(input.slug?.trim() || name);
    if (this.db.getBot(slug)) {
      slug = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
    }

    const nowIso = new Date().toISOString();
    const id = `bot_${crypto.randomBytes(6).toString("hex")}`;
    const homePath = path.join(this.memory.resolveDataDirectory(), "bots", slug);
    const soul = input.soulMarkdown?.trim()
      ? `${input.soulMarkdown.trim()}\n`
      : defaultSoulMarkdown(name);
    const provider = input.provider?.trim() || this.getSettings().defaultBotProvider || "claude";
    const projectPath = input.projectPath?.trim() ? normalizeProjectKey(input.projectPath) : null;

    const bot: BotRecord = {
      id,
      slug,
      name,
      description: extractSoulSummary(soul),
      provider,
      model: input.model?.trim() || null,
      homePath,
      projectPath,
      workspaceId: null,
      agentId: null,
      host: { kind: "local", hostId: "local" },
      teamSharePolicy: { enabled: false, visibility: "private" },
      createdBy: input.actor ?? DEFAULT_OWNER_ACTOR,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.initializeBotHome(bot, soul);
    this.db.saveBot(bot);
    await this.memory.syncFromDisk("bot", bot.id);
    this.onChanged?.("bot", "created", bot.id);
    return bot;
  }

  /**
   * Dual-ownership Bot Home layout (Orca parity):
   * - Host-owned (regenerated on sync): `bot.json`, `AGENTS.md`, `CLAUDE.md`
   * - User/Bot-owned (`writeExclusive`, never clobbered): `SOUL.md`, `MEMORY.md`, `memory/`, `skills/`
   */
  async initializeBotHome(bot: BotRecord, initialSoul?: string): Promise<void> {
    await this.fs.ensureDir(bot.homePath);
    await this.fs.ensureDir(path.join(bot.homePath, "memory"));
    await this.fs.ensureDir(path.join(bot.homePath, "memory", "journal"));
    await this.fs.ensureDir(path.join(bot.homePath, "skills"));

    // User/Bot-owned seeded files (wx exclusive)
    await this.fs.writeExclusive(
      path.join(bot.homePath, "SOUL.md"),
      initialSoul ?? defaultSoulMarkdown(bot.name),
    );
    await this.fs.writeExclusive(
      path.join(bot.homePath, "MEMORY.md"),
      `# ${bot.name} Memory\n\n<!-- Durable facts for ${bot.name}. One fact per line. Use pony_memory_forget to remove rows. -->\n`,
    );

    // Host-owned generated files
    await this.syncHostOwnedFiles(bot);
  }

  async syncHostOwnedFiles(bot: BotRecord): Promise<void> {
    const globalPaths = this.memory.resolveScopePaths("global", "default");
    await this.fs.writeAtomic(
      path.join(bot.homePath, "bot.json"),
      `${JSON.stringify(
        {
          id: bot.id,
          slug: bot.slug,
          name: bot.name,
          provider: bot.provider,
          model: bot.model,
          projectPath: bot.projectPath,
          host: bot.host,
        },
        null,
        2,
      )}\n`,
    );

    const agentsMd = [
      `# ${bot.name} (Pony Bot Home)`,
      "",
      "- Read `SOUL.md` for role, working style, and Never boundaries.",
      "- Read `MEMORY.md` and `memory/<topic>.md` for bot-specific durable notes.",
      `- Global shared memory: ${globalPaths.memoryFile}`,
      ...(bot.projectPath ? [`- Default project workspace: ${bot.projectPath}`] : []),
      "- IMPORTANT: Never delete facts by editing `MEMORY.md` directly — call `pony_memory_forget`. Deleted lines edited directly are restored by Drop Protection.",
      "- IMPORTANT: Keep this Bot Home folder for notes, memory, and skills only. Perform code edits in project worktrees.",
      "",
    ].join("\n");

    await this.fs.writeAtomic(path.join(bot.homePath, "AGENTS.md"), agentsMd);
    await this.fs.writeAtomic(path.join(bot.homePath, "CLAUDE.md"), "@AGENTS.md\n");
  }

  async updateSoul(
    botId: string,
    soulMarkdown: string,
  ): Promise<{ bot: BotRecord; soulMarkdown: string }> {
    const bot = this.db.getBot(botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);
    const normalized = `${soulMarkdown.trimEnd()}\n`;
    await this.fs.writeAtomic(path.join(bot.homePath, "SOUL.md"), normalized);
    const updated: BotRecord = {
      ...bot,
      description: extractSoulSummary(normalized),
      updatedAt: new Date().toISOString(),
    };
    this.db.saveBot(updated);
    this.onChanged?.("bot", "soul_updated", bot.id);
    return { bot: updated, soulMarkdown: normalized };
  }

  async getBotDetail(botId: string): Promise<{
    bot: BotRecord;
    soulMarkdown: string;
    memoryMarkdown: string;
    topics: string[];
    journals: string[];
  }> {
    const bot = this.db.getBot(botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);
    const soulMarkdown = (await this.fs.readText(path.join(bot.homePath, "SOUL.md"))) ?? "";
    const memoryMarkdown = (await this.fs.readText(path.join(bot.homePath, "MEMORY.md"))) ?? "";
    const topics = await this.memory.listTopics("bot", bot.id);
    const journals = await this.memory.listJournals("bot", bot.id);
    return { bot, soulMarkdown, memoryMarkdown, topics, journals };
  }

  async deleteBot(botId: string, deleteFiles = false): Promise<boolean> {
    const bot = this.db.getBot(botId);
    if (!bot) return false;
    const deleted = this.db.deleteBot(bot.id);
    if (deleted && deleteFiles) {
      await this.fs.removeRecursive(bot.homePath);
    }
    this.onChanged?.("bot", "deleted", bot.id);
    return deleted;
  }

  /**
   * Builds Orca-ordered Bot Preamble:
   * Tools -> SOUL.md -> Host Name Override -> Quoted Four-Tier Memory -> Operational Rules.
   */
  async buildBotPreamble(bot: BotRecord, readOnly = false): Promise<string> {
    const soul = (await this.fs.readText(path.join(bot.homePath, "SOUL.md"))) ?? "";
    const memoryBlock = await this.memory.buildAgentMemoryInjection({
      projectPath: bot.projectPath,
      botId: bot.id,
      provider: bot.provider,
    });
    const openItems = this.db.listWorkItems({ botId: bot.id, includeClosed: false }).slice(0, 15);
    const itemsSummary =
      openItems.length > 0
        ? openItems.map((i) => `- #${i.number} [${i.state}] (v${i.version}) ${i.title}`).join("\n")
        : "(no open work items)";

    const parts = [
      `You are ${bot.name}, an autonomous bot running inside Pony. Your home folder is ${bot.homePath}.`,
      "",
      "## Tools (Live Host Capabilities — Always Take Precedence Over Older Notes)",
      "- Memory: `pony_memory_search`, `pony_memory_read`, `pony_memory_remember`, `pony_memory_forget`.",
      "- Work Items: `pony_item_upsert`, `pony_item_list`, `pony_item_close` (track ongoing work & decisions here, never in MEMORY.md).",
      "- Schedules: `pony_schedule_upsert`, `pony_schedule_list`, `pony_schedule_delete` (manage recurring cron / one-shot waits / look-around).",
      ...(bot.projectPath
        ? [
            `- Default Project Repo: ${bot.projectPath} (perform code changes inside project workspaces/worktrees, never inside Bot Home).`,
          ]
        : []),
      "",
      "## SOUL.md",
      soul.trim(),
      `Your active display name is "${bot.name}".`,
      "",
      "## Open Work Items",
      itemsSummary,
    ];

    if (memoryBlock) {
      parts.push("", memoryBlock);
    }

    parts.push(
      "",
      "## Rules",
      "- Bot Home is for notes, memory, and skills only. Do not clone repositories or install code dependencies inside Bot Home.",
      "- Put durable rules, preferences, and lessons into shared memory; put transient progress, PRs, and pending waits into Work Items.",
      "- Never embed secrets or credentials in memory entries.",
    );

    if (readOnly) {
      parts.push(
        "- READ-ONLY PATROL MODE: Do NOT modify files, run destructive shell commands, or push git commits during this Look Around check.",
      );
    }

    return parts.join("\n");
  }

  /**
   * Ensures the per-user Consumer Main Assistant bot exists (`slug: "main-assistant"`).
   * Single-flight guarded so concurrent startup calls never collide on the unique `bots.slug` constraint.
   */
  async ensureMainAssistantBot(
    engine: MainAssistantEngine,
    userName = "你",
    actor: ActorPrincipal = DEFAULT_OWNER_ACTOR,
  ): Promise<BotRecord> {
    if (this.mainAssistantInitInFlight) {
      return this.mainAssistantInitInFlight;
    }
    const run = this.ensureMainAssistantBotInternal(engine, userName, actor).finally(() => {
      if (this.mainAssistantInitInFlight === run) {
        this.mainAssistantInitInFlight = null;
      }
    });
    this.mainAssistantInitInFlight = run;
    return run;
  }

  private async ensureMainAssistantBotInternal(
    engine: MainAssistantEngine,
    userName: string,
    actor: ActorPrincipal,
  ): Promise<BotRecord> {
    const existing = this.db.getBot(MAIN_ASSISTANT_SLUG);
    if (existing) {
      await this.initializeBotHome(existing);
      return existing;
    }

    const nowIso = new Date().toISOString();
    const homePath = path.join(this.memory.resolveDataDirectory(), "assistant");
    const soul = defaultMainAssistantSoul(userName);
    const bot: BotRecord = {
      id: `bot_main_${crypto.randomBytes(4).toString("hex")}`,
      slug: MAIN_ASSISTANT_SLUG,
      name: "小马主助理",
      description: extractSoulSummary(soul),
      provider: engine,
      model: null,
      homePath,
      projectPath: null,
      workspaceId: null,
      agentId: null,
      host: { kind: "local", hostId: "local" },
      teamSharePolicy: { enabled: false, visibility: "private" },
      createdBy: actor,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.initializeBotHome(bot, soul);
    this.db.saveBot(bot);
    await this.memory.syncFromDisk("bot", bot.id);
    this.onChanged?.("bot", "created", bot.id);
    return bot;
  }

  async setMainAssistantEngine(engine: MainAssistantEngine, userName = "你"): Promise<BotRecord> {
    const bot = await this.ensureMainAssistantBot(engine, userName);
    if (bot.provider === engine) {
      return bot;
    }
    const updated: BotRecord = {
      ...bot,
      provider: engine,
      model: null,
      // Clear cached agentId so next ensureBotSession opens a fresh session on the new engine
      agentId: null,
      updatedAt: new Date().toISOString(),
    };
    this.db.saveBot(updated);
    await this.syncHostOwnedFiles(updated);
    this.onChanged?.("bot", "engine_changed", updated.id);
    return updated;
  }

  /**
   * Ensures this Bot has a persistent Paseo Workspace + Agent Home Chat session so users can
   * chat with it via embedded `AgentChat` and automations can wake it with `activeTurnBehavior: "queue"`.
   * Single-flight guarded per bot to prevent concurrent startup calls from creating duplicate workspaces/agents.
   */
  async ensureBotSession(
    paseo: PaseoApi,
    botId: string,
    options: { reset?: boolean } = {},
  ): Promise<{ bot: BotRecord; workspaceId: string; agentId: string }> {
    const initial = this.db.getBot(botId);
    if (!initial) throw new Error(`Bot not found: ${botId}`);
    const lockKey = initial.id;

    while (this.ensureSessionInFlight.has(lockKey)) {
      const inFlight = this.ensureSessionInFlight.get(lockKey)!;
      if (!options.reset) {
        return inFlight;
      }
      await inFlight.catch(() => undefined);
    }

    const run = this.ensureBotSessionInternal(paseo, lockKey, options).finally(() => {
      if (this.ensureSessionInFlight.get(lockKey) === run) {
        this.ensureSessionInFlight.delete(lockKey);
      }
    });
    this.ensureSessionInFlight.set(lockKey, run);
    return run;
  }

  private async ensureBotSessionInternal(
    paseo: PaseoApi,
    botId: string,
    options: { reset?: boolean },
  ): Promise<{ bot: BotRecord; workspaceId: string; agentId: string }> {
    const bot = this.db.getBot(botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);
    await this.initializeBotHome(bot);

    // Reuse existing session if still present in Paseo (unless reset requested)
    if (!options.reset && bot.workspaceId && bot.agentId) {
      const existing = await paseo.agents
        .ref(bot.agentId)
        .refresh()
        .catch(() => null);
      if (existing) {
        return { bot, workspaceId: bot.workspaceId, agentId: bot.agentId };
      }
    }

    let ws = null;
    if (bot.workspaceId) {
      const existingWs = await paseo.workspaces
        .ref(bot.workspaceId)
        .refresh()
        .catch(() => null);
      if (existingWs && !existingWs.archivingAt && existingWs.workspaceDirectory) {
        ws = paseo.workspaces.ref(existingWs);
      }
    }
    if (!ws) {
      ws = await paseo.workspaces.create({
        source: {
          kind: "directory",
          path: bot.homePath,
        },
        title: `Bot: ${bot.name}`,
        metadata: {
          ponyBotId: bot.id,
          ponyBotSlug: bot.slug,
        },
      });
    }

    const providerSpec = await this.resolveProviderModelSpec(paseo, bot);

    const createdAgent = await ws.agents.create({
      title: bot.name,
      config: {
        provider: providerSpec,
      },
      labels: {
        ponyBotId: bot.id,
        ponyBotSlug: bot.slug,
      },
      metadata: {
        ponyBotId: bot.id,
        ponyProjectPath: bot.projectPath,
      },
    });

    const updated: BotRecord = {
      ...bot,
      workspaceId: ws.id,
      agentId: createdAgent.id,
      updatedAt: new Date().toISOString(),
    };
    this.db.saveBot(updated);
    this.onChanged?.("bot", "session_ready", bot.id);
    return { bot: updated, workspaceId: ws.id, agentId: createdAgent.id };
  }

  private async resolveProviderModelSpec(paseo: PaseoApi, bot: BotRecord): Promise<string> {
    if (bot.provider.includes("/")) return bot.provider;
    if (bot.model) return `${bot.provider}/${bot.model}`;
    try {
      const res = await paseo.providers.listModels(bot.provider, { cwd: bot.homePath });
      const models = res.models ?? [];
      const preferred = models.find((m) => m.isDefault) ?? models[0];
      if (preferred?.id) {
        return `${bot.provider}/${preferred.id}`;
      }
    } catch {
      // Fall through to safe provider/default spec
    }
    return `${bot.provider}/default`;
  }

  // --- Work Items 6-state machine ---
  private normalizeOptionalProject(
    incoming: string | null | undefined,
    fallback: string | null,
  ): string | null {
    if (incoming === undefined) return fallback;
    return incoming ? normalizeProjectKey(incoming) : null;
  }

  private updateExistingWorkItem(
    existing: BotWorkItem,
    input: {
      expectedVersion?: number;
      botId?: string | null;
      projectPath?: string | null;
      title: string;
      notes?: string;
      state?: WorkItemState;
      links?: WorkItemLink[];
      ask?: WorkItemDecisionAsk | null;
      dueAt?: string | null;
      snoozeUntil?: string | null;
    },
    nowIso: string,
  ): BotWorkItem {
    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw new Error(
        `Work item #${existing.number} version conflict: expected v${input.expectedVersion}, actual v${existing.version}.`,
      );
    }
    const nextState = input.state ?? existing.state;
    const isClosed = nextState === "done" || nextState === "canceled";
    const updated: BotWorkItem = {
      ...existing,
      botId: input.botId !== undefined ? input.botId : existing.botId,
      projectPath: this.normalizeOptionalProject(input.projectPath, existing.projectPath),
      title: input.title.trim(),
      notes: input.notes ?? existing.notes,
      state: nextState,
      version: existing.version + 1,
      links: input.links ?? existing.links,
      ask: input.ask !== undefined ? input.ask : existing.ask,
      dueAt: input.dueAt !== undefined ? input.dueAt : existing.dueAt,
      snoozeUntil: input.snoozeUntil !== undefined ? input.snoozeUntil : existing.snoozeUntil,
      updatedAt: nowIso,
      closedAt: isClosed ? nowIso : null,
    };
    this.db.saveWorkItem(updated);
    this.onChanged?.("item", "updated", updated.id);
    return updated;
  }

  upsertWorkItem(input: {
    id?: string;
    expectedVersion?: number;
    botId?: string | null;
    projectPath?: string | null;
    title: string;
    notes?: string;
    state?: WorkItemState;
    links?: WorkItemLink[];
    ask?: WorkItemDecisionAsk | null;
    dueAt?: string | null;
    snoozeUntil?: string | null;
    actor?: ActorPrincipal;
  }): BotWorkItem {
    const nowIso = new Date().toISOString();
    if (input.id) {
      const existing = this.db.getWorkItem(input.id);
      if (!existing) throw new Error(`Work item not found: ${input.id}`);
      return this.updateExistingWorkItem(existing, input, nowIso);
    }

    const item: BotWorkItem = {
      id: `item_${crypto.randomBytes(6).toString("hex")}`,
      number: this.db.nextWorkItemNumber(),
      botId: input.botId ?? null,
      projectPath: input.projectPath ? normalizeProjectKey(input.projectPath) : null,
      title: input.title.trim(),
      notes: input.notes ?? "",
      state: input.state ?? "planned",
      version: 1,
      links: input.links ?? [],
      ask: input.ask ?? null,
      dueAt: input.dueAt ?? null,
      snoozeUntil: input.snoozeUntil ?? null,
      actor: input.actor ?? DEFAULT_OWNER_ACTOR,
      createdAt: nowIso,
      updatedAt: nowIso,
      closedAt: null,
    };
    this.db.saveWorkItem(item);
    this.onChanged?.("item", "created", item.id);
    return item;
  }

  async closeWorkItem(input: {
    id: string;
    state?: "done" | "canceled";
    resolutionNote?: string;
  }): Promise<{ item: BotWorkItem; journalPath: string | null; stoppedAutomations: number }> {
    const existing = this.db.getWorkItem(input.id);
    if (!existing) throw new Error(`Work item not found: ${input.id}`);

    const nowIso = new Date().toISOString();
    const state = input.state ?? "done";
    const closed: BotWorkItem = {
      ...existing,
      state,
      version: existing.version + 1,
      updatedAt: nowIso,
      closedAt: nowIso,
    };
    this.db.saveWorkItem(closed);

    const stoppedAutomations = this.db.stopAutomationsForItem(closed.id);

    // Deterministic zero-LLM journal record on item close (Orca parity)
    let journalPath: string | null = null;
    if (closed.botId) {
      journalPath = await this.memory.appendWorkItemJournal({
        scopeKind: "bot",
        scopeId: closed.botId,
        itemNumber: closed.number,
        title: closed.title,
        state,
        resolutionNote: input.resolutionNote,
      });
    } else if (closed.projectPath) {
      journalPath = await this.memory.appendWorkItemJournal({
        scopeKind: "project",
        scopeId: closed.projectPath,
        itemNumber: closed.number,
        title: closed.title,
        state,
        resolutionNote: input.resolutionNote,
      });
    }

    this.onChanged?.("item", "closed", closed.id);
    return { item: closed, journalPath, stoppedAutomations };
  }

  // --- Safe Static Bot Package Snapshot (Share-a-Copy) ---
  async exportBotPackage(botId: string): Promise<{
    snapshot: BotPackageSnapshot;
    warnings: string[];
  }> {
    const bot = this.db.getBot(botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);

    const warnings: string[] = [];
    const rawSoul = (await this.fs.readText(path.join(bot.homePath, "SOUL.md"))) ?? "";
    if (containsSecret(rawSoul)) {
      warnings.push("Redacted secret-like pattern detected inside SOUL.md.");
    }

    const topicNames = await this.memory.listTopics("bot", bot.id);
    const topics: Array<{ name: string; content: string }> = [];
    for (const topicName of topicNames) {
      const content = (await this.memory.readRawMarkdown("bot", bot.id, topicName)) ?? "";
      if (containsSecret(content)) {
        warnings.push(`Redacted secret-like pattern inside memory/${topicName}.md.`);
      }
      topics.push({ name: topicName, content: redactSecrets(content) });
    }

    // Export sanitized skills (strip privileged frontmatter keys)
    const skillsDir = path.join(bot.homePath, "skills");
    const skills: Array<{ name: string; description: string; body: string }> = [];
    const skillFiles = await this.fs.listFiles(skillsDir);
    for (const file of skillFiles) {
      if (!file.endsWith(".md")) continue;
      const content = (await this.fs.readText(path.join(skillsDir, file))) ?? "";
      skills.push(sanitizeSkillMarkdownForExport(content, file.slice(0, -3)));
    }

    const automations = this.db.listAutomations(bot.id).map((rule) => ({
      name: rule.name,
      kind: rule.kind,
      cron: rule.cron,
      intervalMinutes: rule.intervalMinutes,
      precheckCommand: rule.precheckCommand,
      prompt: redactSecrets(rule.prompt),
      readOnly: rule.readOnly,
    }));

    return {
      snapshot: {
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        name: bot.name,
        slug: bot.slug,
        description: bot.description,
        provider: bot.provider,
        model: bot.model,
        soulMarkdown: redactSecrets(rawSoul),
        topics,
        skills,
        automations,
      },
      warnings,
    };
  }

  async importBotPackage(
    snapshot: BotPackageSnapshot,
    actor: ActorPrincipal = DEFAULT_OWNER_ACTOR,
  ): Promise<{ bot: BotRecord; importedAutomations: number }> {
    const bot = await this.createBot({
      name: snapshot.name,
      slug: snapshot.slug,
      provider: snapshot.provider,
      model: snapshot.model,
      soulMarkdown: snapshot.soulMarkdown,
      actor,
    });

    const paths = this.memory.resolveScopePaths("bot", bot.id);
    for (const topic of snapshot.topics) {
      const safeFile = await this.fs.confinePath(paths.topicsDir, `${topic.name}.md`);
      await this.fs.writeAtomic(safeFile, topic.content);
    }

    const skillsDir = path.join(bot.homePath, "skills");
    for (const skill of snapshot.skills) {
      const safeSkillFile = await this.fs.confinePath(skillsDir, `${skill.name}.md`);
      const content = [
        "---",
        `name: ${skill.name}`,
        `description: ${skill.description}`,
        "---",
        "",
        skill.body,
        "",
      ].join("\n");
      await this.fs.writeAtomic(safeSkillFile, content);
    }

    // All imported automations start paused by default (Orca security rule)
    let importedAutomations = 0;
    const nowIso = new Date().toISOString();
    for (const rule of snapshot.automations) {
      this.db.saveAutomation({
        id: `auto_${crypto.randomBytes(6).toString("hex")}`,
        botId: bot.id,
        name: rule.name,
        kind: rule.kind,
        cron: rule.cron,
        intervalMinutes: rule.intervalMinutes,
        deadlineAt: null,
        precheckCommand: rule.precheckCommand,
        prompt: rule.prompt,
        readOnly: rule.readOnly,
        enabled: false,
        linkedItemId: null,
        lastRunAt: null,
        nextRunAt: null,
        lastStatus: "idle",
        lastError: null,
        actor,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      importedAutomations += 1;
    }

    return { bot, importedAutomations };
  }

  // --- Team Shared Bot Catalog (shared volume `/home/paseo/.pony/team/bots/*.json`) ---
  async listTeamBots(teamDir: string): Promise<TeamSharedBot[]> {
    const botsDir = path.join(teamDir, "bots");
    const files = await this.fs.listFiles(botsDir);
    const items: TeamSharedBot[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const raw = await this.fs.readText(path.join(botsDir, file));
      if (!raw) continue;
      try {
        items.push(TeamSharedBotSchema.parse(JSON.parse(raw)));
      } catch {
        // Ignore corrupted entries in shared directory
      }
    }
    return items.sort((a, b) => b.exportedAt.localeCompare(a.exportedAt));
  }

  async publishBotToTeam(
    botId: string,
    teamDir: string,
    publishedBy: string,
  ): Promise<{ published: TeamSharedBot; warnings: string[] }> {
    const { snapshot, warnings } = await this.exportBotPackage(botId);
    const botsDir = path.join(teamDir, "bots");
    await this.fs.ensureDir(botsDir);
    const safeSlug = slugifyBotName(snapshot.slug || snapshot.name);
    const record: TeamSharedBot = {
      slug: safeSlug,
      name: snapshot.name,
      description: snapshot.description,
      provider: snapshot.provider,
      publishedBy,
      exportedAt: snapshot.exportedAt,
      snapshot,
    };
    const targetFile = await this.fs.confinePath(botsDir, `${safeSlug}.json`);
    await this.fs.writeAtomic(targetFile, `${JSON.stringify(record, null, 2)}\n`);
    this.onChanged?.("bot", "team_published", safeSlug);
    return { published: record, warnings };
  }

  async installTeamBot(
    slug: string,
    teamDir: string,
    actor: ActorPrincipal = DEFAULT_OWNER_ACTOR,
  ): Promise<{ bot: BotRecord; importedAutomations: number }> {
    const botsDir = path.join(teamDir, "bots");
    const safeSlug = slugifyBotName(slug);
    const targetFile = await this.fs.confinePath(botsDir, `${safeSlug}.json`);
    const raw = await this.fs.readText(targetFile);
    if (!raw) {
      throw new Error(`Team shared bot not found: ${safeSlug}`);
    }
    const parsed = TeamSharedBotSchema.parse(JSON.parse(raw));
    return this.importBotPackage(parsed.snapshot, actor);
  }
}
