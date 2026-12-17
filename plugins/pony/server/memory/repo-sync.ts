import path from "node:path";
import type { RepoSyncStrategy } from "../../shared/contracts.js";
import type { BotHomeFilesystem } from "../storage/home-fs.js";

export const PONY_MANAGED_MARKER = "<!-- pony:managed-memory -->";
export const PONY_REF_START = "<!-- pony:memory-ref:start -->";
export const PONY_REF_END = "<!-- pony:memory-ref:end -->";

export interface RepoSyncResult {
  strategy: RepoSyncStrategy;
  memoryPath: string;
  updatedFiles: string[];
  preservedUserFiles: string[];
}

function buildReferenceBlock(globalMemoryPath: string): string {
  return [
    PONY_REF_START,
    "## Shared Cross-Agent Memory (Pony)",
    "- Project shared memory: @.pony/memory.md",
    `- Global shared memory: ${globalMemoryPath}`,
    "- Use `pony_memory_search`, `pony_memory_remember`, and `pony_memory_forget` tools to share durable rules, decisions, and lessons across Claude Code, Codex, Antigravity, and other agents.",
    PONY_REF_END,
  ].join("\n");
}

function buildManagedAgentsStub(globalMemoryPath: string): string {
  return [
    PONY_MANAGED_MARKER,
    "# Project Agent Instructions",
    "",
    buildReferenceBlock(globalMemoryPath),
    "",
  ].join("\n");
}

export function upsertReferenceBlock(existing: string, globalMemoryPath: string): string {
  const block = buildReferenceBlock(globalMemoryPath);
  const startIdx = existing.indexOf(PONY_REF_START);
  const endIdx = existing.indexOf(PONY_REF_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + PONY_REF_END.length).trimStart();
    const parts = [before, block, after].filter((p) => p.length > 0);
    return `${parts.join("\n\n")}\n`;
  }
  const trimmed = existing.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

/**
 * Non-destructively synchronizes `<projectRoot>/.pony/memory.md` alongside `AGENTS.md` and `CLAUDE.md`
 * (modeled after Octopus `ProjectMemoryService`: `reference` | `merge` | `separate`).
 */
export async function syncProjectInstructionFiles(input: {
  fs: BotHomeFilesystem;
  projectPath: string;
  globalMemoryPath: string;
  strategy: RepoSyncStrategy;
  initialProjectMemory?: string;
}): Promise<RepoSyncResult> {
  const { fs, projectPath, globalMemoryPath, strategy } = input;
  const ponyDir = path.join(projectPath, ".pony");
  const memoryPath = path.join(ponyDir, "memory.md");
  const agentsPath = path.join(projectPath, "AGENTS.md");
  const claudePath = path.join(projectPath, "CLAUDE.md");

  const updatedFiles: string[] = [];
  const preservedUserFiles: string[] = [];

  await fs.ensureDir(ponyDir);
  const createdMemory = await fs.writeExclusive(
    memoryPath,
    input.initialProjectMemory ??
      "# Project Shared Memory\n\n<!-- Durable facts shared across Claude Code, Codex, Antigravity, and other agents. One fact per line. -->\n",
  );
  if (createdMemory) {
    updatedFiles.push(memoryPath);
  }

  if (strategy === "separate") {
    return { strategy, memoryPath, updatedFiles, preservedUserFiles };
  }

  const existingAgents = await fs.readText(agentsPath);
  const existingClaude = await fs.readText(claudePath);
  const isManagedAgents = existingAgents?.includes(PONY_MANAGED_MARKER) ?? false;

  if (strategy === "reference") {
    if (existingAgents === null || isManagedAgents) {
      const next = buildManagedAgentsStub(globalMemoryPath);
      if (existingAgents !== next) {
        await fs.writeAtomic(agentsPath, next);
        updatedFiles.push(agentsPath);
      }
    } else {
      const next = upsertReferenceBlock(existingAgents, globalMemoryPath);
      if (next !== existingAgents) {
        await fs.writeAtomic(agentsPath, next);
        updatedFiles.push(agentsPath);
      }
      preservedUserFiles.push(agentsPath);
    }

    if (existingClaude === null) {
      await fs.writeAtomic(claudePath, "@AGENTS.md\n");
      updatedFiles.push(claudePath);
    } else if (existingClaude.trim() !== "@AGENTS.md") {
      preservedUserFiles.push(claudePath);
    }
    return { strategy, memoryPath, updatedFiles, preservedUserFiles };
  }

  // strategy === "merge"
  if (existingAgents !== null && !isManagedAgents) {
    const backupPath = path.join(ponyDir, "AGENTS.md.bak");
    await fs.writeAtomic(backupPath, existingAgents);
    updatedFiles.push(backupPath);

    const existingMem = (await fs.readText(memoryPath)) ?? "";
    const merged = [
      existingMem.trimEnd(),
      "",
      "## Imported from AGENTS.md",
      existingAgents.trim(),
      "",
    ].join("\n");
    await fs.writeAtomic(memoryPath, merged);
    updatedFiles.push(memoryPath);
  }

  const stub = buildManagedAgentsStub(globalMemoryPath);
  if (existingAgents !== stub) {
    await fs.writeAtomic(agentsPath, stub);
    updatedFiles.push(agentsPath);
  }

  if (existingClaude === null) {
    await fs.writeAtomic(claudePath, "@AGENTS.md\n");
    updatedFiles.push(claudePath);
  } else if (existingClaude.trim() !== "@AGENTS.md") {
    preservedUserFiles.push(claudePath);
  }

  return { strategy, memoryPath, updatedFiles, preservedUserFiles };
}
