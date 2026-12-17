import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ActorPrincipal,
  AutomationRule,
  AutomationRun,
  BotRecord,
  BotWorkItem,
  MemoryAuditRecord,
  MemoryEntry,
  MemoryFactKind,
  MemoryScopeKind,
} from "../../shared/contracts.js";
import { normalizeCanonicalText } from "../../shared/memory-lines.js";

export interface MemoryTombstone {
  id: string;
  scopeKind: MemoryScopeKind;
  scopeId: string;
  text: string;
  canonicalText: string;
  reason: string;
  removedAt: string;
  expiresAt: string;
}

export class PonyDatabase {
  private readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        home_path TEXT NOT NULL,
        project_path TEXT,
        workspace_id TEXT,
        agent_id TEXT,
        host_json TEXT NOT NULL,
        team_share_json TEXT NOT NULL,
        created_by_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_facts (
        id TEXT PRIMARY KEY,
        scope_kind TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        date TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        canonical_text TEXT NOT NULL,
        source TEXT NOT NULL,
        actor_json TEXT NOT NULL,
        topic TEXT,
        readonly INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_scope
        ON memory_facts(scope_kind, scope_id, topic);
      CREATE INDEX IF NOT EXISTS idx_memory_canonical
        ON memory_facts(scope_kind, scope_id, canonical_text);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        fact_id UNINDEXED,
        scope_kind UNINDEXED,
        scope_id UNINDEXED,
        text,
        source,
        topic,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS memory_audit (
        id TEXT PRIMARY KEY,
        scope_kind TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        action TEXT NOT NULL,
        summary TEXT NOT NULL,
        before_text TEXT,
        after_text TEXT,
        actor_json TEXT NOT NULL,
        undoable INTEGER NOT NULL DEFAULT 1,
        undone INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_audit_scope
        ON memory_audit(scope_kind, scope_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS memory_tombstones (
        id TEXT PRIMARY KEY,
        scope_kind TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        text TEXT NOT NULL,
        canonical_text TEXT NOT NULL,
        reason TEXT NOT NULL,
        removed_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tombstones_scope
        ON memory_tombstones(scope_kind, scope_id, expires_at);

      CREATE TABLE IF NOT EXISTS work_items (
        id TEXT PRIMARY KEY,
        number INTEGER NOT NULL UNIQUE,
        bot_id TEXT,
        project_path TEXT,
        title TEXT NOT NULL,
        notes TEXT NOT NULL,
        state TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        links_json TEXT NOT NULL,
        ask_json TEXT,
        due_at TEXT,
        snooze_until TEXT,
        actor_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_work_items_bot ON work_items(bot_id, state);
      CREATE INDEX IF NOT EXISTS idx_work_items_project ON work_items(project_path, state);

      CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        cron TEXT,
        interval_minutes INTEGER,
        deadline_at TEXT,
        precheck_command TEXT,
        prompt TEXT NOT NULL,
        read_only INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        linked_item_id TEXT,
        last_run_at TEXT,
        next_run_at TEXT,
        last_status TEXT NOT NULL DEFAULT 'idle',
        last_error TEXT,
        actor_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_automations_bot ON automations(bot_id);
      CREATE INDEX IF NOT EXISTS idx_automations_enabled ON automations(enabled, next_run_at);

      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_automation_runs_started
        ON automation_runs(started_at DESC);

      CREATE TABLE IF NOT EXISTS project_memory_overrides (
        project_path TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL,
        repo_sync_strategy TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  }

  // --- Counts ---
  getCounts(): {
    bots: number;
    memories: number;
    openItems: number;
    enabledAutomations: number;
  } {
    const bots = Number(this.db.prepare("SELECT COUNT(*) AS c FROM bots").get()?.c ?? 0);
    const memories = Number(
      this.db.prepare("SELECT COUNT(*) AS c FROM memory_facts").get()?.c ?? 0,
    );
    const openItems = Number(
      this.db
        .prepare("SELECT COUNT(*) AS c FROM work_items WHERE state NOT IN ('done', 'canceled')")
        .get()?.c ?? 0,
    );
    const enabledAutomations = Number(
      this.db.prepare("SELECT COUNT(*) AS c FROM automations WHERE enabled = 1").get()?.c ?? 0,
    );
    return { bots, memories, openItems, enabledAutomations };
  }

  // --- Bots ---
  listBots(): BotRecord[] {
    const rows = this.db.prepare("SELECT * FROM bots ORDER BY created_at DESC").all();
    return rows.map((row) => this.mapBot(row));
  }

  getBot(idOrSlug: string): BotRecord | null {
    const row = this.db
      .prepare("SELECT * FROM bots WHERE id = ? OR slug = ? LIMIT 1")
      .get(idOrSlug, idOrSlug);
    return row ? this.mapBot(row) : null;
  }

  getBotByAgentId(agentId: string): BotRecord | null {
    const row = this.db.prepare("SELECT * FROM bots WHERE agent_id = ? LIMIT 1").get(agentId);
    return row ? this.mapBot(row) : null;
  }

  getBotByHomePath(homePath: string): BotRecord | null {
    const row = this.db.prepare("SELECT * FROM bots WHERE home_path = ? LIMIT 1").get(homePath);
    return row ? this.mapBot(row) : null;
  }

  saveBot(bot: BotRecord): void {
    this.db
      .prepare(
        `INSERT INTO bots (
          id, slug, name, description, provider, model, home_path, project_path,
          workspace_id, agent_id, host_json, team_share_json, created_by_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          slug = excluded.slug,
          name = excluded.name,
          description = excluded.description,
          provider = excluded.provider,
          model = excluded.model,
          home_path = excluded.home_path,
          project_path = excluded.project_path,
          workspace_id = excluded.workspace_id,
          agent_id = excluded.agent_id,
          host_json = excluded.host_json,
          team_share_json = excluded.team_share_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        bot.id,
        bot.slug,
        bot.name,
        bot.description,
        bot.provider,
        bot.model,
        bot.homePath,
        bot.projectPath,
        bot.workspaceId,
        bot.agentId,
        JSON.stringify(bot.host),
        JSON.stringify(bot.teamSharePolicy),
        JSON.stringify(bot.createdBy),
        bot.createdAt,
        bot.updatedAt,
      );
  }

  deleteBot(botId: string): boolean {
    const res = this.db.prepare("DELETE FROM bots WHERE id = ?").run(botId);
    this.db.prepare("DELETE FROM automations WHERE bot_id = ?").run(botId);
    return Number(res.changes) > 0;
  }

  private mapBot(row: Record<string, unknown>): BotRecord {
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      description: String(row.description),
      provider: String(row.provider),
      model: row.model ? String(row.model) : null,
      homePath: String(row.home_path),
      projectPath: row.project_path ? String(row.project_path) : null,
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      agentId: row.agent_id ? String(row.agent_id) : null,
      host: JSON.parse(String(row.host_json)),
      teamSharePolicy: JSON.parse(String(row.team_share_json)),
      createdBy: JSON.parse(String(row.created_by_json)),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // --- Memories ---
  insertMemory(entry: MemoryEntry): void {
    const canonical = normalizeCanonicalText(entry.text);
    this.db
      .prepare(
        `INSERT INTO memory_facts (
          id, scope_kind, scope_id, date, kind, text, canonical_text, source, actor_json, topic, readonly, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          date = excluded.date,
          kind = excluded.kind,
          text = excluded.text,
          canonical_text = excluded.canonical_text,
          source = excluded.source,
          actor_json = excluded.actor_json,
          topic = excluded.topic,
          readonly = excluded.readonly,
          updated_at = excluded.updated_at`,
      )
      .run(
        entry.id,
        entry.scopeKind,
        entry.scopeId,
        entry.date,
        entry.kind,
        entry.text,
        canonical,
        entry.source,
        JSON.stringify(entry.actor),
        entry.topic,
        entry.readonly ? 1 : 0,
        entry.createdAt,
        entry.updatedAt,
      );
    this.db.prepare("DELETE FROM memory_fts WHERE fact_id = ?").run(entry.id);
    this.db
      .prepare(
        "INSERT INTO memory_fts (fact_id, scope_kind, scope_id, text, source, topic) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(entry.id, entry.scopeKind, entry.scopeId, entry.text, entry.source, entry.topic ?? "");
  }

  findDuplicateMemory(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    text: string,
    topic: string | null = null,
  ): MemoryEntry | null {
    const canonical = normalizeCanonicalText(text);
    const row = this.db
      .prepare(
        `SELECT * FROM memory_facts
         WHERE scope_kind = ? AND scope_id = ? AND canonical_text = ? AND COALESCE(topic, '') = COALESCE(?, '')
         LIMIT 1`,
      )
      .get(scopeKind, scopeId, canonical, topic ?? "");
    return row ? this.mapMemory(row) : null;
  }

  getMemoryById(id: string): MemoryEntry | null {
    const row = this.db.prepare("SELECT * FROM memory_facts WHERE id = ? LIMIT 1").get(id);
    return row ? this.mapMemory(row) : null;
  }

  deleteMemoryById(id: string): MemoryEntry | null {
    const existing = this.getMemoryById(id);
    if (!existing) return null;
    this.db.prepare("DELETE FROM memory_facts WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM memory_fts WHERE fact_id = ?").run(id);
    return existing;
  }

  replaceScopeIndexMemories(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    entries: MemoryEntry[],
  ): void {
    const existingIds = this.db
      .prepare(
        "SELECT id FROM memory_facts WHERE scope_kind = ? AND scope_id = ? AND topic IS NULL",
      )
      .all(scopeKind, scopeId)
      .map((r) => String(r.id));
    for (const id of existingIds) {
      this.db.prepare("DELETE FROM memory_fts WHERE fact_id = ?").run(id);
    }
    this.db
      .prepare("DELETE FROM memory_facts WHERE scope_kind = ? AND scope_id = ? AND topic IS NULL")
      .run(scopeKind, scopeId);
    for (const entry of entries) {
      this.insertMemory(entry);
    }
  }

  listMemories(filter: {
    scopeKind?: MemoryScopeKind;
    scopeId?: string;
    topic?: string | null;
    limit?: number;
  }): MemoryEntry[] {
    const clauses: string[] = [];
    const params: (string | number | null)[] = [];
    if (filter.scopeKind) {
      clauses.push("scope_kind = ?");
      params.push(filter.scopeKind);
    }
    if (filter.scopeId) {
      clauses.push("scope_id = ?");
      params.push(filter.scopeId);
    }
    if (filter.topic !== undefined) {
      if (filter.topic === null) {
        clauses.push("topic IS NULL");
      } else {
        clauses.push("topic = ?");
        params.push(filter.topic);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = filter.limit ?? 200;
    const rows = this.db
      .prepare(`SELECT * FROM memory_facts ${where} ORDER BY date DESC, updated_at DESC LIMIT ?`)
      .all(...params, limit);
    return rows.map((row) => this.mapMemory(row));
  }

  searchMemories(input: {
    query: string;
    scopes?: Array<{ scopeKind: MemoryScopeKind; scopeId: string }>;
    limit?: number;
  }): MemoryEntry[] {
    const trimmed = input.query.trim();
    const limit = input.limit ?? 25;
    if (!trimmed) {
      if (!input.scopes || input.scopes.length === 0) {
        return this.listMemories({ limit });
      }
      const out: MemoryEntry[] = [];
      for (const s of input.scopes) {
        out.push(...this.listMemories({ scopeKind: s.scopeKind, scopeId: s.scopeId, limit }));
      }
      return out.slice(0, limit);
    }

    // Build safe FTS5 match query with prefix tokens; fall back to LIKE for CJK/punctuation queries.
    const tokens = trimmed
      .split(/\s+/)
      .map((t) => t.replace(/["'*^(){}[\]:-]/g, "").trim())
      .filter((t) => t.length > 0);

    const results: MemoryEntry[] = [];
    const seen = new Set<string>();

    const scopeMatch = (entry: MemoryEntry): boolean => {
      if (!input.scopes || input.scopes.length === 0) return true;
      return input.scopes.some(
        (s) => s.scopeKind === entry.scopeKind && s.scopeId === entry.scopeId,
      );
    };

    const pushUnique = (rows: Record<string, unknown>[]) => {
      for (const row of rows) {
        const entry = this.mapMemory(row);
        if (!scopeMatch(entry) || seen.has(entry.id)) continue;
        seen.add(entry.id);
        results.push(entry);
        if (results.length >= limit) return true;
      }
      return false;
    };

    if (tokens.length > 0) {
      const ftsExpr = tokens.map((t) => `"${t}"*`).join(" OR ");
      try {
        const rows = this.db
          .prepare(
            `SELECT mf.* FROM memory_fts f
             JOIN memory_facts mf ON mf.id = f.fact_id
             WHERE memory_fts MATCH ?
             ORDER BY bm25(memory_fts)
             LIMIT ?`,
          )
          .all(ftsExpr, limit * 3);
        if (pushUnique(rows)) return results;
      } catch {
        // Fall through to LIKE fallback
      }
    }

    // Substring fallback (essential for Chinese / CJK phrases where unicode61 may not segment words)
    const likePattern = `%${trimmed.toLowerCase()}%`;
    const likeRows = this.db
      .prepare(
        `SELECT * FROM memory_facts
         WHERE lower(text) LIKE ? OR lower(source) LIKE ? OR lower(COALESCE(topic, '')) LIKE ?
         ORDER BY date DESC, updated_at DESC
         LIMIT ?`,
      )
      .all(likePattern, likePattern, likePattern, limit * 3);
    pushUnique(likeRows);
    return results;
  }

  private mapMemory(row: Record<string, unknown>): MemoryEntry {
    return {
      id: String(row.id),
      scopeKind: String(row.scope_kind) as MemoryScopeKind,
      scopeId: String(row.scope_id),
      date: String(row.date),
      kind: String(row.kind) as MemoryFactKind,
      text: String(row.text),
      source: String(row.source),
      actor: JSON.parse(String(row.actor_json)) as ActorPrincipal,
      topic: row.topic ? String(row.topic) : null,
      readonly: Number(row.readonly) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // --- Audit Log (External, tamper-resistant, capped at 1000 per scope) ---
  insertAudit(record: MemoryAuditRecord): void {
    this.db
      .prepare(
        `INSERT INTO memory_audit (
          id, scope_kind, scope_id, action, summary, before_text, after_text, actor_json, undoable, undone, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.scopeKind,
        record.scopeId,
        record.action,
        record.summary,
        record.beforeText,
        record.afterText,
        JSON.stringify(record.actor),
        record.undoable ? 1 : 0,
        record.undone ? 1 : 0,
        record.createdAt,
      );
    // Keep latest 1000 audit entries per scope (Orca parity)
    this.db
      .prepare(
        `DELETE FROM memory_audit
         WHERE scope_kind = ? AND scope_id = ?
           AND id NOT IN (
             SELECT id FROM memory_audit
             WHERE scope_kind = ? AND scope_id = ?
             ORDER BY created_at DESC LIMIT 1000
           )`,
      )
      .run(record.scopeKind, record.scopeId, record.scopeKind, record.scopeId);
  }

  getAuditById(id: string): MemoryAuditRecord | null {
    const row = this.db.prepare("SELECT * FROM memory_audit WHERE id = ? LIMIT 1").get(id);
    return row ? this.mapAudit(row) : null;
  }

  markAuditUndone(id: string): void {
    this.db.prepare("UPDATE memory_audit SET undone = 1 WHERE id = ?").run(id);
  }

  listAudit(filter: {
    scopeKind?: MemoryScopeKind;
    scopeId?: string;
    limit?: number;
  }): MemoryAuditRecord[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter.scopeKind) {
      clauses.push("scope_kind = ?");
      params.push(filter.scopeKind);
    }
    if (filter.scopeId) {
      clauses.push("scope_id = ?");
      params.push(filter.scopeId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM memory_audit ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, filter.limit ?? 50);
    return rows.map((row) => this.mapAudit(row));
  }

  private mapAudit(row: Record<string, unknown>): MemoryAuditRecord {
    return {
      id: String(row.id),
      scopeKind: String(row.scope_kind) as MemoryScopeKind,
      scopeId: String(row.scope_id),
      action: String(row.action) as MemoryAuditRecord["action"],
      summary: String(row.summary),
      beforeText: row.before_text !== null ? String(row.before_text) : null,
      afterText: row.after_text !== null ? String(row.after_text) : null,
      actor: JSON.parse(String(row.actor_json)),
      undoable: Number(row.undoable) === 1,
      undone: Number(row.undone) === 1,
      createdAt: String(row.created_at),
    };
  }

  // --- Tombstones (14-day Re-add Guard) ---
  insertTombstone(tombstone: MemoryTombstone): void {
    this.db
      .prepare(
        `INSERT INTO memory_tombstones (
          id, scope_kind, scope_id, text, canonical_text, reason, removed_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tombstone.id,
        tombstone.scopeKind,
        tombstone.scopeId,
        tombstone.text,
        tombstone.canonicalText,
        tombstone.reason,
        tombstone.removedAt,
        tombstone.expiresAt,
      );
  }

  listActiveTombstones(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    nowIso = new Date().toISOString(),
  ): MemoryTombstone[] {
    this.db.prepare("DELETE FROM memory_tombstones WHERE expires_at < ?").run(nowIso);
    const rows = this.db
      .prepare(
        "SELECT * FROM memory_tombstones WHERE scope_kind = ? AND scope_id = ? AND expires_at >= ?",
      )
      .all(scopeKind, scopeId, nowIso);
    return rows.map((row) => ({
      id: String(row.id),
      scopeKind: String(row.scope_kind) as MemoryScopeKind,
      scopeId: String(row.scope_id),
      text: String(row.text),
      canonicalText: String(row.canonical_text),
      reason: String(row.reason),
      removedAt: String(row.removed_at),
      expiresAt: String(row.expires_at),
    }));
  }

  // --- Work Items ---
  nextWorkItemNumber(): number {
    const row = this.db.prepare("SELECT MAX(number) AS m FROM work_items").get();
    return Number(row?.m ?? 0) + 1;
  }

  getWorkItem(id: string): BotWorkItem | null {
    const row = this.db.prepare("SELECT * FROM work_items WHERE id = ? LIMIT 1").get(id);
    return row ? this.mapWorkItem(row) : null;
  }

  listWorkItems(filter: {
    botId?: string;
    projectPath?: string;
    includeClosed?: boolean;
  }): BotWorkItem[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.botId) {
      clauses.push("bot_id = ?");
      params.push(filter.botId);
    }
    if (filter.projectPath) {
      clauses.push("project_path = ?");
      params.push(filter.projectPath);
    }
    if (!filter.includeClosed) {
      clauses.push("state NOT IN ('done', 'canceled')");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM work_items ${where} ORDER BY number DESC`)
      .all(...params);
    return rows.map((row) => this.mapWorkItem(row));
  }

  saveWorkItem(item: BotWorkItem): void {
    this.db
      .prepare(
        `INSERT INTO work_items (
          id, number, bot_id, project_path, title, notes, state, version,
          links_json, ask_json, due_at, snooze_until, actor_json, created_at, updated_at, closed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          bot_id = excluded.bot_id,
          project_path = excluded.project_path,
          title = excluded.title,
          notes = excluded.notes,
          state = excluded.state,
          version = excluded.version,
          links_json = excluded.links_json,
          ask_json = excluded.ask_json,
          due_at = excluded.due_at,
          snooze_until = excluded.snooze_until,
          updated_at = excluded.updated_at,
          closed_at = excluded.closed_at`,
      )
      .run(
        item.id,
        item.number,
        item.botId,
        item.projectPath,
        item.title,
        item.notes,
        item.state,
        item.version,
        JSON.stringify(item.links),
        item.ask ? JSON.stringify(item.ask) : null,
        item.dueAt,
        item.snoozeUntil,
        JSON.stringify(item.actor),
        item.createdAt,
        item.updatedAt,
        item.closedAt,
      );
  }

  private mapWorkItem(row: Record<string, unknown>): BotWorkItem {
    return {
      id: String(row.id),
      number: Number(row.number),
      botId: row.bot_id ? String(row.bot_id) : null,
      projectPath: row.project_path ? String(row.project_path) : null,
      title: String(row.title),
      notes: String(row.notes),
      state: String(row.state) as BotWorkItem["state"],
      version: Number(row.version),
      links: JSON.parse(String(row.links_json)),
      ask: row.ask_json ? JSON.parse(String(row.ask_json)) : null,
      dueAt: row.due_at ? String(row.due_at) : null,
      snoozeUntil: row.snooze_until ? String(row.snooze_until) : null,
      actor: JSON.parse(String(row.actor_json)),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      closedAt: row.closed_at ? String(row.closed_at) : null,
    };
  }

  // --- Automations ---
  listAutomations(botId?: string): AutomationRule[] {
    const rows = botId
      ? this.db
          .prepare("SELECT * FROM automations WHERE bot_id = ? ORDER BY created_at DESC")
          .all(botId)
      : this.db.prepare("SELECT * FROM automations ORDER BY created_at DESC").all();
    return rows.map((row) => this.mapAutomation(row));
  }

  getAutomation(id: string): AutomationRule | null {
    const row = this.db.prepare("SELECT * FROM automations WHERE id = ? LIMIT 1").get(id);
    return row ? this.mapAutomation(row) : null;
  }

  saveAutomation(rule: AutomationRule): void {
    this.db
      .prepare(
        `INSERT INTO automations (
          id, bot_id, name, kind, cron, interval_minutes, deadline_at, precheck_command,
          prompt, read_only, enabled, linked_item_id, last_run_at, next_run_at,
          last_status, last_error, actor_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          kind = excluded.kind,
          cron = excluded.cron,
          interval_minutes = excluded.interval_minutes,
          deadline_at = excluded.deadline_at,
          precheck_command = excluded.precheck_command,
          prompt = excluded.prompt,
          read_only = excluded.read_only,
          enabled = excluded.enabled,
          linked_item_id = excluded.linked_item_id,
          last_run_at = excluded.last_run_at,
          next_run_at = excluded.next_run_at,
          last_status = excluded.last_status,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
      )
      .run(
        rule.id,
        rule.botId,
        rule.name,
        rule.kind,
        rule.cron,
        rule.intervalMinutes,
        rule.deadlineAt,
        rule.precheckCommand,
        rule.prompt,
        rule.readOnly ? 1 : 0,
        rule.enabled ? 1 : 0,
        rule.linkedItemId,
        rule.lastRunAt,
        rule.nextRunAt,
        rule.lastStatus,
        rule.lastError,
        JSON.stringify(rule.actor),
        rule.createdAt,
        rule.updatedAt,
      );
  }

  deleteAutomation(id: string): boolean {
    const res = this.db.prepare("DELETE FROM automations WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  stopAutomationsForItem(itemId: string): number {
    const res = this.db
      .prepare(
        "UPDATE automations SET enabled = 0, updated_at = ? WHERE linked_item_id = ? AND enabled = 1",
      )
      .run(new Date().toISOString(), itemId);
    return Number(res.changes);
  }

  insertAutomationRun(run: AutomationRun): void {
    this.db
      .prepare(
        `INSERT INTO automation_runs (id, automation_id, bot_id, status, summary, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           summary = excluded.summary,
           finished_at = excluded.finished_at`,
      )
      .run(
        run.id,
        run.automationId,
        run.botId,
        run.status,
        run.summary,
        run.startedAt,
        run.finishedAt,
      );
    this.db
      .prepare(
        `DELETE FROM automation_runs
         WHERE id NOT IN (SELECT id FROM automation_runs ORDER BY started_at DESC LIMIT 200)`,
      )
      .run();
  }

  listRecentRuns(botId?: string, limit = 30): AutomationRun[] {
    const rows = botId
      ? this.db
          .prepare(
            "SELECT * FROM automation_runs WHERE bot_id = ? ORDER BY started_at DESC LIMIT ?",
          )
          .all(botId, limit)
      : this.db
          .prepare("SELECT * FROM automation_runs ORDER BY started_at DESC LIMIT ?")
          .all(limit);
    return rows.map((row) => ({
      id: String(row.id),
      automationId: String(row.automation_id),
      botId: String(row.bot_id),
      status: String(row.status) as AutomationRun["status"],
      summary: String(row.summary),
      startedAt: String(row.started_at),
      finishedAt: row.finished_at ? String(row.finished_at) : null,
    }));
  }

  private mapAutomation(row: Record<string, unknown>): AutomationRule {
    return {
      id: String(row.id),
      botId: String(row.bot_id),
      name: String(row.name),
      kind: String(row.kind) as AutomationRule["kind"],
      cron: row.cron ? String(row.cron) : null,
      intervalMinutes: row.interval_minutes !== null ? Number(row.interval_minutes) : null,
      deadlineAt: row.deadline_at ? String(row.deadline_at) : null,
      precheckCommand: row.precheck_command ? String(row.precheck_command) : null,
      prompt: String(row.prompt),
      readOnly: Number(row.read_only) === 1,
      enabled: Number(row.enabled) === 1,
      linkedItemId: row.linked_item_id ? String(row.linked_item_id) : null,
      lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
      nextRunAt: row.next_run_at ? String(row.next_run_at) : null,
      lastStatus: String(row.last_status) as AutomationRule["lastStatus"],
      lastError: row.last_error ? String(row.last_error) : null,
      actor: JSON.parse(String(row.actor_json)),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // --- Per-Project Memory Overrides (persisted durably on daemon) ---
  listProjectOverrides(): Record<
    string,
    { enabled: boolean; repoSyncStrategy?: "reference" | "merge" | "separate" }
  > {
    const rows = this.db
      .prepare("SELECT project_path, enabled, repo_sync_strategy FROM project_memory_overrides")
      .all();
    const out: Record<
      string,
      { enabled: boolean; repoSyncStrategy?: "reference" | "merge" | "separate" }
    > = {};
    for (const row of rows) {
      const key = String(row.project_path);
      const strategy = row.repo_sync_strategy
        ? (String(row.repo_sync_strategy) as "reference" | "merge" | "separate")
        : undefined;
      out[key] = {
        enabled: Number(row.enabled) === 1,
        ...(strategy ? { repoSyncStrategy: strategy } : {}),
      };
    }
    return out;
  }

  setProjectOverride(input: {
    projectPath: string;
    enabled: boolean;
    repoSyncStrategy?: "reference" | "merge" | "separate";
  }): void {
    this.db
      .prepare(
        `INSERT INTO project_memory_overrides (project_path, enabled, repo_sync_strategy, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(project_path) DO UPDATE SET
           enabled = excluded.enabled,
           repo_sync_strategy = COALESCE(excluded.repo_sync_strategy, project_memory_overrides.repo_sync_strategy),
           updated_at = excluded.updated_at`,
      )
      .run(
        input.projectPath,
        input.enabled ? 1 : 0,
        input.repoSyncStrategy ?? null,
        new Date().toISOString(),
      );
  }
}
