import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { RepoSyncStrategySchema } from "./contracts.js";

export const ProjectMemoryOverrideSchema = z.object({
  enabled: z.boolean(),
  repoSyncStrategy: RepoSyncStrategySchema.optional(),
});
export type ProjectMemoryOverride = z.infer<typeof ProjectMemoryOverrideSchema>;

export const PonySettingsSchema = z.object({
  /** Whether Global + Project shared memory injection is enabled by default for non-Bot agents. */
  globalMemoryInjectionEnabled: z.boolean().default(true),
  /** Per-project root path override: projectPath -> { enabled, repoSyncStrategy? }. */
  projectOverrides: z.record(z.string(), ProjectMemoryOverrideSchema).default({}),
  /** Default strategy for syncing repo-level AGENTS.md / CLAUDE.md without clobbering user content. */
  defaultRepoSyncStrategy: RepoSyncStrategySchema.default("reference"),
  /** Custom persistent root directory for Pony data (default: ~/.pony). */
  dataDirectory: z.string().default(""),
  /** Max MEMORY.md index lines injected into agent system prompts (Orca default: 200). */
  memoryIndexLineCap: z.number().int().min(20).max(500).default(200),
  /** Enable automatic Orca-grade Drop Protection + 14-day Re-add Guard on turn completion. */
  guardrailsEnabled: z.boolean().default(true),
  /** Enable automatic nightly deterministic + background-agent Memory Tidy-up. */
  nightlyTidyUpEnabled: z.boolean().default(true),
  /** Hour (0-23, local time) to trigger nightly Memory Tidy-up. */
  nightlyTidyUpHour: z.number().int().min(0).max(23).default(3),
  /** Enable background automation scheduler (Cron / One-shot Wait / Look Around). */
  schedulerEnabled: z.boolean().default(true),
  /** Default provider used when creating new Bots or background Tidy-up agents. */
  defaultBotProvider: z.string().default("claude"),
  /** Engine backing the Consumer Main Assistant chat (`claude` | `antigravity` | `codex`). */
  mainAssistantEngine: z.enum(["claude", "antigravity", "codex"]).default("claude"),
  /** Default UI mode for non-technical users (hides Git/Diff/Projects clutter). */
  consumerModeEnabled: z.boolean().default(true),
  /** Reserved: optional team shared memory directory or remote endpoint for future team mode. */
  teamSharedMemoryPath: z.string().default(""),
  /** Reserved: treat team shared memory layer as read-only unless explicitly allowed. */
  teamMemoryReadOnly: z.boolean().default(true),
});

export type PonySettingsValues = z.infer<typeof PonySettingsSchema>;

export const DEFAULT_PONY_SETTINGS: PonySettingsValues = PonySettingsSchema.parse({});

export const ponySettingsDefinition = defineSettings({
  id: "pony",
  scope: "host",
  version: 1,
  schema: PonySettingsSchema,
});

export function isProjectMemoryEnabled(
  settings: PonySettingsValues,
  projectPath: string | null | undefined,
): boolean {
  if (!projectPath) {
    return settings.globalMemoryInjectionEnabled;
  }
  const normalized = normalizeProjectKey(projectPath);
  const override = settings.projectOverrides[normalized] ?? settings.projectOverrides[projectPath];
  if (override !== undefined) {
    return override.enabled;
  }
  return settings.globalMemoryInjectionEnabled;
}

export function resolveProjectSyncStrategy(
  settings: PonySettingsValues,
  projectPath: string | null | undefined,
): z.infer<typeof RepoSyncStrategySchema> {
  if (projectPath) {
    const normalized = normalizeProjectKey(projectPath);
    const override =
      settings.projectOverrides[normalized] ?? settings.projectOverrides[projectPath];
    if (override?.repoSyncStrategy) {
      return override.repoSyncStrategy;
    }
  }
  return settings.defaultRepoSyncStrategy;
}

export function normalizeProjectKey(projectPath: string): string {
  const trimmed = projectPath.trim();
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}
