import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promisify } from "node:util";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginNotifications } from "@getpaseo/plugin/server";
import type {
  ActorPrincipal,
  AutomationKind,
  AutomationRule,
  AutomationRun,
} from "../../shared/contracts.js";
import { DEFAULT_OWNER_ACTOR } from "../../shared/contracts.js";
import type { PonySettingsValues } from "../../shared/settings.js";
import type { PonyBotManager } from "../bots/manager.js";
import type { PonyMemoryEngine } from "../memory/engine.js";
import {
  buildHashedSnapshot,
  buildTidyUpOpsPrompt,
  extractJsonOpsFromAgentOutput,
} from "../memory/upkeep.js";
import type { PonyDatabase } from "../storage/db.js";
import { computeNextCronDate } from "./cron.js";

const execFileAsync = promisify(execFile);

export class PonyAutomationScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly runningIds = new Set<string>();
  private lastNightlyDate: string | null = null;

  constructor(
    private readonly db: PonyDatabase,
    private readonly bots: PonyBotManager,
    private readonly memory: PonyMemoryEngine,
    private readonly getPaseo: () => PaseoApi | null,
    private readonly notifications: PluginNotifications | null,
    private readonly getSettings: () => PonySettingsValues,
    private readonly onChanged?: (action: string, id?: string) => void,
  ) {}

  start(tickMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  computeNextRun(
    rule: Pick<AutomationRule, "kind" | "cron" | "intervalMinutes" | "deadlineAt">,
    now = new Date(),
  ): string | null {
    if (rule.kind === "once") {
      return rule.deadlineAt ?? new Date(now.getTime() + 7 * 86_400_000).toISOString();
    }
    if (rule.kind === "interval") {
      const minutes = Math.max(1, rule.intervalMinutes ?? 60);
      return new Date(now.getTime() + minutes * 60_000).toISOString();
    }
    const cronExpr =
      rule.cron?.trim() || (rule.kind === "look_around" ? "0 */4 * * 1-5" : "0 9 * * *");
    return computeNextCronDate(cronExpr, now)?.toISOString() ?? null;
  }

  private resolveCronField(
    kind: AutomationKind,
    incoming: string | null | undefined,
    existing: AutomationRule | null,
  ): string | null {
    if (incoming !== undefined) return incoming;
    if (kind === "look_around") return "0 */4 * * 1-5";
    return existing?.cron ?? null;
  }

  private resolveIntervalField(
    kind: AutomationKind,
    incoming: number | null | undefined,
    existing: AutomationRule | null,
  ): number | null {
    if (incoming !== undefined) return incoming;
    if (existing?.intervalMinutes !== undefined && existing.intervalMinutes !== null) {
      return existing.intervalMinutes;
    }
    return kind === "interval" ? 60 : null;
  }

  private createAutomationBase(
    botId: string,
    kind: AutomationKind,
    actor: ActorPrincipal | undefined,
    nowIso: string,
  ): AutomationRule {
    return {
      id: `auto_${crypto.randomBytes(6).toString("hex")}`,
      botId,
      name: "",
      kind,
      cron: null,
      intervalMinutes: null,
      deadlineAt: null,
      precheckCommand: null,
      prompt: "",
      readOnly: kind === "look_around",
      enabled: true,
      linkedItemId: null,
      lastRunAt: null,
      nextRunAt: null,
      lastStatus: "idle",
      lastError: null,
      actor: actor ?? DEFAULT_OWNER_ACTOR,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  private buildAutomationRule(
    botId: string,
    input: {
      name: string;
      kind: AutomationKind;
      cron?: string | null;
      intervalMinutes?: number | null;
      deadlineAt?: string | null;
      precheckCommand?: string | null;
      prompt: string;
      readOnly?: boolean;
      enabled?: boolean;
      linkedItemId?: string | null;
      actor?: ActorPrincipal;
    },
    existing: AutomationRule | null,
    now: Date,
  ): AutomationRule {
    const nowIso = now.toISOString();
    const base = existing ?? this.createAutomationBase(botId, input.kind, input.actor, nowIso);
    const enabled = input.enabled ?? base.enabled;
    const cron = this.resolveCronField(input.kind, input.cron, existing);
    const intervalMinutes = this.resolveIntervalField(input.kind, input.intervalMinutes, existing);
    const deadlineAt = input.deadlineAt ?? base.deadlineAt;

    return {
      ...base,
      name: input.name.trim(),
      kind: input.kind,
      cron,
      intervalMinutes,
      deadlineAt,
      precheckCommand: input.precheckCommand?.trim() || null,
      prompt: input.prompt.trim(),
      readOnly: input.readOnly ?? base.readOnly,
      enabled,
      linkedItemId: input.linkedItemId ?? base.linkedItemId,
      nextRunAt: enabled
        ? this.computeNextRun({ kind: input.kind, cron, intervalMinutes, deadlineAt }, now)
        : null,
      updatedAt: nowIso,
    };
  }

  upsertAutomation(input: {
    id?: string;
    botId: string;
    name: string;
    kind: AutomationKind;
    cron?: string | null;
    intervalMinutes?: number | null;
    deadlineAt?: string | null;
    precheckCommand?: string | null;
    prompt: string;
    readOnly?: boolean;
    enabled?: boolean;
    linkedItemId?: string | null;
    actor?: ActorPrincipal;
  }): AutomationRule {
    const bot = this.db.getBot(input.botId);
    if (!bot) throw new Error(`Bot not found: ${input.botId}`);
    const existing = input.id ? this.db.getAutomation(input.id) : null;
    const rule = this.buildAutomationRule(bot.id, input, existing, new Date());
    this.db.saveAutomation(rule);
    this.onChanged?.("upsert", rule.id);
    return rule;
  }

  deleteAutomation(id: string): boolean {
    const deleted = this.db.deleteAutomation(id);
    if (deleted) this.onChanged?.("deleted", id);
    return deleted;
  }

  async runPrecheck(command: string, cwd: string): Promise<{ ok: boolean; output: string }> {
    try {
      const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
      const args = process.platform === "win32" ? ["/c", command] : ["-lc", command];
      const { stdout, stderr } = await execFileAsync(shell, args, {
        cwd,
        timeout: 20_000,
        maxBuffer: 128 * 1024,
      });
      return { ok: true, output: `${stdout}${stderr}`.trim().slice(0, 500) };
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string; message?: string };
      return {
        ok: false,
        output: `${err.stdout ?? ""}${err.stderr ?? ""}`.trim() || err.message || "precheck failed",
      };
    }
  }

  async executeAutomation(
    automationId: string,
    options: { skipPrecheck?: boolean } = {},
  ): Promise<AutomationRun> {
    const rule = this.db.getAutomation(automationId);
    if (!rule) throw new Error(`Automation not found: ${automationId}`);
    if (this.runningIds.has(rule.id)) {
      throw new Error(`Automation '${rule.name}' is already running.`);
    }

    const bot = this.db.getBot(rule.botId);
    if (!bot) throw new Error(`Bot not found for automation: ${rule.botId}`);

    this.runningIds.add(rule.id);
    const now = new Date();
    const runId = `run_${crypto.randomBytes(6).toString("hex")}`;
    const run: AutomationRun = {
      id: runId,
      automationId: rule.id,
      botId: bot.id,
      status: "running",
      summary: "Starting...",
      startedAt: now.toISOString(),
      finishedAt: null,
    };
    this.db.insertAutomationRun(run);
    this.db.saveAutomation({
      ...rule,
      lastStatus: "running",
      lastError: null,
      updatedAt: now.toISOString(),
    });
    this.onChanged?.("run_started", rule.id);

    try {
      // Zero-token precheck gate
      if (!options.skipPrecheck && rule.precheckCommand) {
        const precheckCwd = bot.projectPath || bot.homePath;
        const check = await this.runPrecheck(rule.precheckCommand, precheckCwd);
        if (!check.ok) {
          const finished: AutomationRun = {
            ...run,
            status: "skipped_precheck",
            summary: `Skipped by precheck: ${check.output.slice(0, 200)}`,
            finishedAt: new Date().toISOString(),
          };
          this.db.insertAutomationRun(finished);
          this.finishRuleState(rule, "skipped_precheck", null);
          return finished;
        }
      }

      const paseo = this.getPaseo();
      if (!paseo) {
        throw new Error("Paseo daemon API handle is unavailable.");
      }

      const { agentId } = await this.bots.ensureBotSession(paseo, bot.id);
      const modeHeader = rule.readOnly
        ? "[Pony Look Around — READ-ONLY PATROL: inspect state only, make no edits or pushes.]"
        : `[Pony Automation: ${rule.name} (${rule.kind})]`;
      const wakePrompt = `${modeHeader}\n\n${rule.prompt}`;

      await paseo.agents.ref(agentId).send(wakePrompt, { activeTurnBehavior: "queue" });

      const finished: AutomationRun = {
        ...run,
        status: "completed",
        summary: `Queued prompt to bot '${bot.name}' (agent ${agentId}).`,
        finishedAt: new Date().toISOString(),
      };
      this.db.insertAutomationRun(finished);
      this.finishRuleState(rule, "completed", null);

      await this.notifications
        ?.send({
          title: `Pony · ${bot.name}`,
          body: `Automation "${rule.name}" dispatched.`,
          key: `pony-auto-${rule.id}`,
        })
        .catch(() => undefined);

      return finished;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const finished: AutomationRun = {
        ...run,
        status: "failed",
        summary: message.slice(0, 300),
        finishedAt: new Date().toISOString(),
      };
      this.db.insertAutomationRun(finished);
      this.finishRuleState(rule, "failed", message);
      return finished;
    } finally {
      this.runningIds.delete(rule.id);
    }
  }

  private finishRuleState(
    rule: AutomationRule,
    status: AutomationRule["lastStatus"],
    error: string | null,
  ): void {
    const now = new Date();
    const disableAfterRun = rule.kind === "once" && status === "completed";
    const enabled = disableAfterRun ? false : rule.enabled;
    this.db.saveAutomation({
      ...rule,
      enabled,
      lastRunAt: now.toISOString(),
      nextRunAt: enabled ? this.computeNextRun(rule, now) : null,
      lastStatus: status,
      lastError: error,
      updatedAt: now.toISOString(),
    });
    this.onChanged?.("run_finished", rule.id);
  }

  /**
   * Optional background-agent v2 Ops Tidy-up pass (uses Paseo `background: true` hidden agent).
   * Falls back cleanly to deterministic tidy-up if no provider/session is available.
   */
  async runBackgroundAgentTidyUp(input: {
    scopeKind: "global" | "project" | "bot";
    scopeId: string;
  }): Promise<{
    migratedStatusCount: number;
    appliedOpsCount: number;
    skippedOpsCount: number;
    summary: string;
  }> {
    const paseo = this.getPaseo();
    const raw = await this.memory.readRawMarkdown(input.scopeKind, input.scopeId);
    if (!raw || !paseo) {
      return this.memory.runTidyUp(input);
    }

    const { rendered, refs } = buildHashedSnapshot(raw);
    if (refs.size < 4) {
      return this.memory.runTidyUp(input);
    }

    const topics = await this.memory.listTopics(input.scopeKind, input.scopeId);
    const prompt = buildTidyUpOpsPrompt({
      scopeLabel: `${input.scopeKind}:${input.scopeId}`,
      hashedSnapshot: rendered,
      existingTopics: topics,
    });

    try {
      const settings = this.getSettings();
      const paths = this.memory.resolveScopePaths(input.scopeKind, input.scopeId);
      const helper = await paseo.agents.create({
        cwd: paths.rootDir,
        title: `Pony Memory Tidy-up (${input.scopeKind})`,
        background: true,
        config: {
          provider: settings.defaultBotProvider || "claude",
        },
        labels: {
          ponyInternal: "tidy-up",
        },
      });
      try {
        await paseo.agents.ref(helper.id).run(prompt);
        const timeline = await paseo.agents
          .ref(helper.id)
          .timeline.refetch({ direction: "tail", limit: 8, wholeTurns: true })
          .catch(() => null);
        const assistantTexts: string[] = [];
        for (const row of timeline?.entries ?? []) {
          const item = row.item;
          if (
            item &&
            typeof item === "object" &&
            "type" in item &&
            item.type === "assistant_message" &&
            "text" in item &&
            typeof item.text === "string"
          ) {
            assistantTexts.push(item.text);
          }
        }
        const ops = extractJsonOpsFromAgentOutput(assistantTexts.join("\n"));
        return await this.memory.runTidyUp({ ...input, ops });
      } finally {
        await paseo.agents
          .ref(helper.id)
          .archive()
          .catch(() => undefined);
      }
    } catch {
      return this.memory.runTidyUp(input);
    }
  }

  async tick(now = new Date()): Promise<void> {
    const settings = this.getSettings();
    if (settings.schedulerEnabled) {
      const nowMs = now.getTime();
      const rules = this.db.listAutomations();
      for (const rule of rules) {
        if (!rule.enabled || this.runningIds.has(rule.id)) continue;
        if (!rule.nextRunAt) continue;
        if (Date.parse(rule.nextRunAt) <= nowMs) {
          void this.executeAutomation(rule.id, { skipPrecheck: false }).catch(() => undefined);
        }
      }
    }

    // Nightly deterministic + background tidy-up sweep
    if (settings.nightlyTidyUpEnabled && now.getHours() === settings.nightlyTidyUpHour) {
      const today = now.toISOString().slice(0, 10);
      if (this.lastNightlyDate !== today) {
        this.lastNightlyDate = today;
        void this.memory
          .runTidyUp({ scopeKind: "global", scopeId: "default" })
          .catch(() => undefined);
        for (const bot of this.db.listBots()) {
          void this.memory.runTidyUp({ scopeKind: "bot", scopeId: bot.id }).catch(() => undefined);
        }
      }
    }
  }
}
