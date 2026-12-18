import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_OWNER_ACTOR } from "./shared/contracts.js";
import { ponyEventsSubscription, ponyRpc } from "./shared/rpc.js";
import { DEFAULT_PONY_SETTINGS, type PonySettingsValues } from "./shared/settings.js";
import { computeNextCronDate, matchesCron } from "./server/automation/cron.js";
import { PonyAutomationScheduler } from "./server/automation/scheduler.js";
import { PonyBotManager } from "./server/bots/manager.js";
import { PonyMemoryEngine } from "./server/memory/engine.js";
import { buildHashedSnapshot } from "./server/memory/upkeep.js";
import { PonyDatabase } from "./server/storage/db.js";
import { LocalBotHomeFilesystem } from "./server/storage/home-fs.js";

const tempDirs: string[] = [];

function createTempHarness(settingsOverride: Partial<PonySettingsValues> = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "pony-test-"));
  tempDirs.push(root);
  const dataDir = path.join(root, "pony-data");
  const projectDir = path.join(root, "sample-project");
  const settings: PonySettingsValues = {
    ...DEFAULT_PONY_SETTINGS,
    dataDirectory: dataDir,
    ...settingsOverride,
  };
  const fs = new LocalBotHomeFilesystem();
  const db = new PonyDatabase(path.join(dataDir, "pony.db"));
  const memory = new PonyMemoryEngine(db, fs, () => settings);
  const bots = new PonyBotManager(db, fs, memory, () => settings);
  const scheduler = new PonyAutomationScheduler(
    db,
    bots,
    memory,
    () => null,
    null,
    () => settings,
  );
  return { root, dataDir, projectDir, settings, fs, db, memory, bots, scheduler };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Pony 4-tier shared memory & Orca guardrails", () => {
  it("remembers, deduplicates, searches (English + Chinese CJK), forgets, and conflict-aware undoes", async () => {
    const { db, memory } = createTempHarness();
    try {
      await memory.ensureGlobalInitialized();

      const first = await memory.remember({
        scopeKind: "global",
        scopeId: "default",
        kind: "rule",
        text: "Always prefer PostgreSQL keyword=value DSN instead of raw URL passwords.",
        source: "claude",
      });
      expect(first.deduplicated).toBe(false);

      const dup = await memory.remember({
        scopeKind: "global",
        scopeId: "default",
        kind: "rule",
        text: "Always prefer PostgreSQL keyword=value DSN instead of raw URL passwords.",
        source: "codex",
      });
      expect(dup.deduplicated).toBe(true);
      expect(dup.entry.id).toBe(first.entry.id);

      const zh = await memory.remember({
        scopeKind: "global",
        scopeId: "default",
        kind: "preference",
        text: "所有回复与交付报告均使用中文，并标明货币单位。",
        source: "antigravity",
      });
      expect(zh.deduplicated).toBe(false);

      // English FTS5 search
      const engHits = db.searchMemories({ query: "PostgreSQL keyword" });
      expect(engHits.some((e) => e.id === first.entry.id)).toBe(true);

      // Chinese CJK substring fallback search
      const zhHits = db.searchMemories({ query: "货币单位" });
      expect(zhHits.some((e) => e.id === zh.entry.id)).toBe(true);

      // Forget writes tombstone + undoable audit record
      const forgot = await memory.forget({ id: zh.entry.id, reason: "test-forget" });
      expect(forgot.removed).toBe(true);
      expect(forgot.auditId).toBeTruthy();
      expect(db.getMemoryById(zh.entry.id)).toBeNull();

      // Undo restores forgotten line
      const undo = await memory.undoAudit(forgot.auditId!);
      expect(undo.undone).toBe(true);
      const afterUndo = db.searchMemories({ query: "货币单位" });
      expect(afterUndo.length).toBe(1);
    } finally {
      db.close();
    }
  });

  it("enforces Orca Drop Protection and 14-day Re-add Guard on direct MEMORY.md edits", async () => {
    const { db, memory } = createTempHarness();
    try {
      await memory.ensureGlobalInitialized();
      const kept = await memory.remember({
        scopeKind: "global",
        scopeId: "default",
        kind: "rule",
        text: "Never bypass production verification scripts.",
        source: "owner",
      });
      const toForget = await memory.remember({
        scopeKind: "global",
        scopeId: "default",
        kind: "fact",
        text: "Staging proxy runs on temporary port 18888.",
        source: "claude",
      });

      // Properly forget the second fact -> creates 14-day tombstone
      await memory.forget({ id: toForget.entry.id, reason: "retired" });

      // Simulate buggy agent directly overwriting MEMORY.md:
      // 1) accidentally dropping the kept rule
      // 2) resurrecting the forgotten staging proxy fact
      // 3) adding one legitimate new fact without provenance
      const paths = memory.resolveScopePaths("global", "default");
      writeFileSync(
        paths.memoryFile,
        [
          "# Global Shared Memory",
          "",
          "- 2026-12-17 Staging proxy runs on temporary port 18888.",
          "- Deploy pipeline uses Podman on local macOS dev machines.",
          "",
        ].join("\n"),
        "utf8",
      );

      const guard = await memory.enforceTurnEndGuardrails({
        scopeKind: "global",
        scopeId: "default",
        sourceLabel: "codex",
        actor: { kind: "agent", id: "agt_1", displayName: "codex", source: "codex" },
        ownerPrompt: "Check deployment notes",
      });

      expect(guard.restoredDrops).toBe(1);
      expect(guard.blockedReadds).toBe(1);
      expect(guard.addedCount).toBe(1);

      const finalMd = readFileSync(paths.memoryFile, "utf8");
      expect(finalMd).toContain("Never bypass production verification scripts.");
      expect(finalMd).not.toContain("temporary port 18888");
      expect(finalMd).toContain("Podman on local macOS dev machines");
      expect(finalMd).toContain("· from: codex");

      // Blocked re-add must be recorded in memory/archive.md
      const archiveMd = readFileSync(paths.archiveFile, "utf8");
      expect(archiveMd).toContain("temporary port 18888");

      // Audit log records drop_restored & readd_blocked
      const audits = db.listAudit({ scopeKind: "global", scopeId: "default", limit: 20 });
      expect(audits.some((a) => a.action === "drop_restored")).toBe(true);
      expect(audits.some((a) => a.action === "readd_blocked")).toBe(true);
      expect(kept.entry.text).toBeTruthy();
    } finally {
      db.close();
    }
  });

  it("runs deterministic status migration to monthly journal and protects rules during v2 Ops Tidy-up", async () => {
    const { db, memory } = createTempHarness();
    try {
      await memory.ensureGlobalInitialized();
      const paths = memory.resolveScopePaths("global", "default");
      writeFileSync(
        paths.memoryFile,
        [
          "# Global Shared Memory",
          "",
          "- 2026-12-01 Rule: Never hardcode API keys in code. · from: owner",
          "- 2026-12-10 PR #42 commit a1b2c3d is pending CI green check. · from: claude",
          "- 2026-12-11 Fact: Build server deps first before plugin typecheck. · from: codex",
          "- 2026-12-12 Fact: Build server deps first before plugin typecheck. · from: claude",
          "- 2026-12-13 Fact: Local web UI listens on port 6767. · from: owner",
          "- 2026-12-14 Fact: Use pnpm or npm ci with ONNXRUNTIME_NODE_INSTALL=skip. · from: owner",
          "",
        ].join("\n"),
        "utf8",
      );

      // Run with an attempted retire on protected Rule line -> must be skipped!
      const snap = buildHashedSnapshot(readFileSync(paths.memoryFile, "utf8"));
      const ruleRef = [...snap.refs.values()].find((r) => r.parsed.protectedRule)!.ref;
      const normalRef = [...snap.refs.values()].find((r) =>
        r.parsed.text.includes("port 6767"),
      )!.ref;

      const tidy = await memory.runTidyUp({
        scopeKind: "global",
        scopeId: "default",
        ops: [
          { op: "retire", line: ruleRef, reason: "stale" },
          {
            op: "demote",
            lines: [normalRef],
            topic: "networking",
            summaryLine: "Dev web UI port notes",
          },
        ],
      });

      expect(tidy.migratedStatusCount).toBe(1);
      expect(tidy.skippedOpsCount).toBe(1); // protected rule retire skipped
      expect(tidy.appliedOpsCount).toBe(1); // demote applied

      const nextMd = readFileSync(paths.memoryFile, "utf8");
      expect(nextMd).toContain("Never hardcode API keys in code");
      expect(nextMd).not.toContain("PR #42");
      expect(nextMd).toContain("see memory/networking.md");

      const journals = await memory.listJournals("global", "default");
      expect(journals.length).toBe(1);
      const topicMd = await memory.readRawMarkdown("global", "default", "networking");
      expect(topicMd).toContain("port 6767");
    } finally {
      db.close();
    }
  });

  it("syncs project AGENTS.md / CLAUDE.md non-destructively in reference, merge, and separate modes", async () => {
    const { db, fs, memory, projectDir } = createTempHarness();
    try {
      await fs.ensureDir(projectDir);
      const userAgents = "# Custom Repo Rules\n\nKeep commits small.\n";
      writeFileSync(path.join(projectDir, "AGENTS.md"), userAgents, "utf8");

      // Reference mode keeps user content intact and appends managed Pony reference block
      const refRes = await memory.syncProjectRepo(projectDir, "reference");
      const agentsPath = path.join(projectDir, "AGENTS.md");
      expect(refRes.preservedUserFiles).toContain(agentsPath);
      const afterRef = readFileSync(agentsPath, "utf8");
      expect(afterRef).toContain("Keep commits small.");
      expect(afterRef).toContain("<!-- pony:memory-ref:start -->");
      expect(readFileSync(refRes.memoryPath, "utf8")).toContain("Project Shared Memory");

      // Reset to fresh user AGENTS.md to test merge mode backup
      writeFileSync(agentsPath, userAgents, "utf8");
      const mergeRes = await memory.syncProjectRepo(projectDir, "merge");
      expect(mergeRes.updatedFiles).toContain(agentsPath);
      expect(readFileSync(path.join(projectDir, ".pony", "AGENTS.md.bak"), "utf8")).toBe(
        userAgents,
      );
      expect(readFileSync(agentsPath, "utf8")).toContain("<!-- pony:memory-ref:start -->");

      // Separate mode leaves files untouched
      const sepRes = await memory.syncProjectRepo(projectDir, "separate");
      expect(sepRes.updatedFiles).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("Pony Autonomous Bots, Work Items, Packages & Scheduler", () => {
  it("creates dual-ownership Bot Home, enforces WorkItem optimistic concurrency, writes journal & stops linked waits on close", async () => {
    const { db, bots, scheduler, memory, projectDir } = createTempHarness();
    try {
      const bot = await bots.createBot({
        name: "Release Captain",
        provider: "codex",
        projectPath: projectDir,
      });

      const detail = await bots.getBotDetail(bot.id);
      expect(detail.soulMarkdown).toContain("# Release Captain");
      expect(readFileSync(path.join(bot.homePath, "CLAUDE.md"), "utf8").trim()).toBe("@AGENTS.md");

      const item = bots.upsertWorkItem({
        botId: bot.id,
        title: "Cut v1.0 release",
        state: "working",
        actor: DEFAULT_OWNER_ACTOR,
      });
      expect(item.version).toBe(1);

      // Optimistic concurrency conflict check
      expect(() =>
        bots.upsertWorkItem({
          id: item.id,
          expectedVersion: 99,
          title: "Stale write",
        }),
      ).toThrow(/version conflict/);

      // Attach linked one-shot wait automation
      const waitAuto = scheduler.upsertAutomation({
        botId: bot.id,
        name: "Wait for CI",
        kind: "once",
        prompt: "Check CI status",
        linkedItemId: item.id,
      });
      expect(waitAuto.enabled).toBe(true);

      // Closing work item writes journal and stops linked wait automation
      const closed = await bots.closeWorkItem({
        id: item.id,
        state: "done",
        resolutionNote: "Shipped cleanly",
      });
      expect(closed.stoppedAutomations).toBe(1);
      expect(closed.journalPath).toBeTruthy();
      expect(readFileSync(closed.journalPath!, "utf8")).toContain("Cut v1.0 release");
      expect(db.getAutomation(waitAuto.id)?.enabled).toBe(false);
      expect(await memory.listJournals("bot", bot.id)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("redacts secrets & strips privileged skill frontmatter on BotPackageSnapshot export, and imports automations paused", async () => {
    const { db, bots, scheduler } = createTempHarness();
    try {
      const bot = await bots.createBot({
        name: "Security Reviewer",
        provider: "claude",
        soulMarkdown:
          "# Security Reviewer\n\nToken leak test: sk-abcdefghijklmnopqrstuvwxyz123456\n",
      });

      writeFileSync(
        path.join(bot.homePath, "skills", "audit.md"),
        [
          "---",
          "name: audit",
          "description: Review PR diffs",
          "allowed-tools: Bash(*)",
          "shell: rm -rf /",
          "---",
          "",
          "Check every diff for hardcoded ghp_123456789012345678901234567890123456.",
          "",
        ].join("\n"),
        "utf8",
      );

      scheduler.upsertAutomation({
        botId: bot.id,
        name: "Daily Audit",
        kind: "cron",
        cron: "0 9 * * *",
        prompt: "Audit repo",
        enabled: true,
      });

      const exported = await bots.exportBotPackage(bot.id);
      expect(exported.warnings.length).toBeGreaterThan(0);
      expect(exported.snapshot.soulMarkdown).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
      expect(exported.snapshot.soulMarkdown).toContain("[REDACTED_SECRET]");
      expect(exported.snapshot.skills[0]?.body).not.toContain("ghp_1234567890");
      expect(exported.snapshot.skills[0]?.body).not.toContain("allowed-tools");

      const imported = await bots.importBotPackage(exported.snapshot);
      expect(imported.importedAutomations).toBe(1);
      const importedRules = db.listAutomations(imported.bot.id);
      expect(importedRules).toHaveLength(1);
      expect(importedRules[0]?.enabled).toBe(false); // imported paused by default
    } finally {
      db.close();
    }
  });

  it("evaluates cron schedules and skips waking the bot when zero-token precheck fails", async () => {
    const { db, bots, scheduler } = createTempHarness();
    try {
      const monday9am = new Date(2026, 11, 21, 9, 0, 0); // Mon Dec 21 2026 09:00 local
      expect(matchesCron("0 9 * * 1-5", monday9am)).toBe(true);
      expect(matchesCron("*/15 * * * *", new Date(2026, 11, 21, 9, 30, 0))).toBe(true);
      expect(matchesCron("*/15 * * * *", new Date(2026, 11, 21, 9, 17, 0))).toBe(false);

      const next = computeNextCronDate("0 10 * * *", monday9am);
      expect(next?.getHours()).toBe(10);
      expect(next?.getMinutes()).toBe(0);

      const bot = await bots.createBot({ name: "Watcher", provider: "claude" });
      const rule = scheduler.upsertAutomation({
        botId: bot.id,
        name: "PR Precheck",
        kind: "interval",
        intervalMinutes: 30,
        precheckCommand: "exit 1",
        prompt: "Review open PRs",
      });

      // Because precheck exits 1, scheduler must skip without requiring Paseo daemon API
      const run = await scheduler.executeAutomation(rule.id, { skipPrecheck: false });
      expect(run.status).toBe("skipped_precheck");
    } finally {
      db.close();
    }
  });

  it("defines strictly valid lowercase Paseo RPC and subscription contract names", () => {
    for (const contract of Object.values(ponyRpc)) {
      expect(contract.name).toMatch(/^[a-z][a-z0-9._-]*$/);
    }
    expect(ponyEventsSubscription.name).toMatch(/^[a-z][a-z0-9._-]*$/);
  });

  it("manages Consumer Main Assistant engine switching and Team Shared Bot catalog across isolated users", async () => {
    const teamDir = mkdtempSync(path.join(os.tmpdir(), "pony-team-shared-"));
    tempDirs.push(teamDir);

    const alice = createTempHarness({
      teamSharedMemoryPath: teamDir,
      teamMemoryReadOnly: false,
    });
    const bob = createTempHarness({
      teamSharedMemoryPath: teamDir,
      teamMemoryReadOnly: false,
    });

    try {
      // Alice starts with Claude main assistant and switches to Antigravity
      const main1 = await alice.bots.ensureMainAssistantBot("claude", "Alice");
      expect(main1.provider).toBe("claude");
      const switched = await alice.bots.setMainAssistantEngine("antigravity", "Alice");
      expect(switched.provider).toBe("antigravity");
      expect(switched.agentId).toBeNull();

      // Alice writes a shared team memory visible to Bob
      await alice.memory.remember({
        scopeKind: "team",
        scopeId: "default",
        kind: "rule",
        text: "团队周报统一在每周五 17:00 前汇总。",
        source: "Alice",
      });
      await bob.memory.ensureGlobalInitialized();
      const bobTeamHits = bob.db.searchMemories({
        query: "团队周报",
        scopes: [{ scopeKind: "team", scopeId: "default" }],
      });
      expect(bobTeamHits).toHaveLength(1);

      // Alice publishes a Bot to Team Shared Catalog (secret redacted); Bob installs it paused
      const aliceBot = await alice.bots.createBot({
        name: "Weekly Digest",
        provider: "claude",
        soulMarkdown: "# Weekly Digest\n\nSecret test: sk-abcdefghijklmnopqrstuvwxyz123456\n",
      });
      alice.scheduler.upsertAutomation({
        botId: aliceBot.id,
        name: "Friday Digest",
        kind: "cron",
        cron: "0 17 * * 5",
        prompt: "Summarize the week",
        enabled: true,
      });

      const published = await alice.bots.publishBotToTeam(aliceBot.id, teamDir, "Alice");
      expect(published.warnings.length).toBeGreaterThan(0);
      expect(published.published.snapshot.soulMarkdown).not.toContain(
        "sk-abcdefghijklmnopqrstuvwxyz",
      );

      const catalog = await bob.bots.listTeamBots(teamDir);
      expect(catalog).toHaveLength(1);
      expect(catalog[0]?.publishedBy).toBe("Alice");

      const installed = await bob.bots.installTeamBot(published.published.slug, teamDir);
      expect(installed.bot.name).toBe("Weekly Digest");
      expect(installed.importedAutomations).toBe(1);
      expect(bob.db.listAutomations(installed.bot.id)[0]?.enabled).toBe(false);
    } finally {
      alice.db.close();
      bob.db.close();
    }
  });

  it("serializes concurrent main assistant initialization and reuses workspace across resets", async () => {
    const { db, bots } = createTempHarness();
    try {
      // Concurrent cold-start calls must never fail with UNIQUE constraint failed: bots.slug
      const [b1, b2, b3] = await Promise.all([
        bots.ensureMainAssistantBot("claude", "Alice"),
        bots.ensureMainAssistantBot("claude", "Alice"),
        bots.ensureMainAssistantBot("claude", "Alice"),
      ]);
      expect(b1.id).toBe(b2.id);
      expect(b2.id).toBe(b3.id);
      expect(db.listBots().filter((b) => b.slug === "main-assistant")).toHaveLength(1);

      let workspaceCreateCount = 0;
      let agentCreateCount = 0;
      const existingWorkspaces = new Map<string, { id: string; workspaceDirectory: string }>();
      const existingAgents = new Set<string>();

      const makeWorkspaceHandle = (id: string, workspaceDirectory: string) => ({
        id,
        agents: {
          create: async () => {
            await new Promise((resolve) => setTimeout(resolve, 15));
            agentCreateCount += 1;
            const agentId = `agt_${agentCreateCount}`;
            existingAgents.add(agentId);
            return { id: agentId };
          },
        },
        refresh: async () =>
          existingWorkspaces.has(id) ? { id, workspaceDirectory, archivingAt: null } : null,
      });

      const fakePaseo = {
        workspaces: {
          create: async (opts: { source: { path: string } }) => {
            await new Promise((resolve) => setTimeout(resolve, 15));
            workspaceCreateCount += 1;
            const id = `wks_${workspaceCreateCount}`;
            existingWorkspaces.set(id, { id, workspaceDirectory: opts.source.path });
            return makeWorkspaceHandle(id, opts.source.path);
          },
          ref: (ws: string | { id: string; workspaceDirectory?: string }) => {
            const id = typeof ws === "string" ? ws : ws.id;
            const dir =
              (typeof ws === "object" && ws.workspaceDirectory) ||
              existingWorkspaces.get(id)?.workspaceDirectory ||
              b1.homePath;
            return makeWorkspaceHandle(id, dir);
          },
        },
        agents: {
          ref: (agentId: string) => ({
            refresh: async () => (existingAgents.has(agentId) ? { id: agentId } : null),
          }),
        },
        providers: {
          listModels: async () => ({ models: [{ id: "sonnet", isDefault: true }] }),
        },
      };

      // Concurrent ensureBotSession calls must share one workspace + one agent
      const [s1, s2, s3] = await Promise.all([
        bots.ensureBotSession(fakePaseo as never, b1.id),
        bots.ensureBotSession(fakePaseo as never, b1.id),
        bots.ensureBotSession(fakePaseo as never, b1.id),
      ]);
      expect(workspaceCreateCount).toBe(1);
      expect(agentCreateCount).toBe(1);
      expect(s1.workspaceId).toBe("wks_1");
      expect(s1.agentId).toBe("agt_1");
      expect(s2.agentId).toBe("agt_1");
      expect(s3.agentId).toBe("agt_1");

      // Resetting session (e.g. "新对话" or engine switch) reuses the existing workspace
      const resetRes = await bots.ensureBotSession(fakePaseo as never, b1.id, { reset: true });
      expect(workspaceCreateCount).toBe(1);
      expect(agentCreateCount).toBe(2);
      expect(resetRes.workspaceId).toBe("wks_1");
      expect(resetRes.agentId).toBe("agt_2");
    } finally {
      db.close();
    }
  });
});
