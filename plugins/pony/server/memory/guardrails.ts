import {
  extractBulletLines,
  formatMemoryLine,
  jaccardSimilarity,
  normalizeCanonicalText,
  parseMemoryDocument,
  todayIsoDate,
  tokenizeForSimilarity,
  type ParsedMemoryLine,
} from "../../shared/memory-lines.js";
import type { MemoryTombstone } from "../storage/db.js";

export interface MemoryGuardrailResult {
  nextMarkdown: string;
  changed: boolean;
  restoredDrops: ParsedMemoryLine[];
  blockedReadds: ParsedMemoryLine[];
  archivedLines: string[];
  addedLines: ParsedMemoryLine[];
}

const READD_SIMILARITY_THRESHOLD = 0.8;
const OWNER_OVERRIDE_COVERAGE_THRESHOLD = 0.5;

function ownerPromptReaffirmsLine(factText: string, ownerPrompt: string | undefined): boolean {
  if (!ownerPrompt || ownerPrompt.trim().length === 0) return false;
  const factTokens = tokenizeForSimilarity(factText);
  if (factTokens.size === 0) return false;
  const promptTokens = tokenizeForSimilarity(ownerPrompt);
  let matched = 0;
  for (const token of factTokens) {
    if (promptTokens.has(token)) matched += 1;
  }
  return matched / factTokens.size >= OWNER_OVERRIDE_COVERAGE_THRESHOLD;
}

/**
 * Orca-grade real-time turn-end memory protection:
 * 1. Drop Protection: any previously persisted bullet removed by direct agent file overwrite is restored.
 *    (Intentional deletion must go through controlled `pony_memory_forget` / UI / Tidy-up / Undo.)
 * 2. 14-Day Re-add Guard: newly appended bullets that closely match recently retired/forgotten tombstones
 *    (Jaccard >= 0.8) without explicit owner reaffirmation (>= 50% token overlap) are blocked and archived.
 * 3. Host Provenance Stamping: newly added bullets missing ` · from:` get stamped with the actor/agent source.
 */
function stampProvenanceIfNeeded(
  line: ParsedMemoryLine,
  sourceLabel: string,
  now: Date,
): { raw: string; entry: ParsedMemoryLine; stamped: boolean } {
  if (line.date && line.source) {
    return { raw: line.raw, entry: line, stamped: false };
  }
  const date = line.date ?? todayIsoDate(now);
  const source = line.source ?? sourceLabel;
  const raw = formatMemoryLine({ date, kind: line.kind, text: line.text, source });
  return { raw, entry: { ...line, raw, date, source }, stamped: true };
}

function findBlockingTombstone(
  line: ParsedMemoryLine,
  canon: string,
  activeTombstones: MemoryTombstone[],
  ownerPrompt?: string,
): MemoryTombstone | null {
  const matched = activeTombstones.find(
    (t) =>
      t.canonicalText === canon ||
      jaccardSimilarity(t.text, line.text) >= READD_SIMILARITY_THRESHOLD,
  );
  if (!matched || ownerPromptReaffirmsLine(line.text, ownerPrompt)) {
    return null;
  }
  return matched;
}

export function applyTurnEndMemoryGuardrails(input: {
  previousMarkdown: string;
  currentMarkdown: string;
  activeTombstones: MemoryTombstone[];
  sourceLabel: string;
  ownerPrompt?: string;
  now?: Date;
}): MemoryGuardrailResult {
  const { previousMarkdown, currentMarkdown, activeTombstones, sourceLabel, ownerPrompt } = input;
  const now = input.now ?? new Date();
  const prevBullets = extractBulletLines(previousMarkdown);
  const currentLines = parseMemoryDocument(currentMarkdown);

  const prevCanonicals = new Set(prevBullets.map((b) => normalizeCanonicalText(b.text)));
  const currentCanonicals = new Set(
    currentLines
      .filter((l) => l.isBullet && l.text.length > 0)
      .map((l) => normalizeCanonicalText(l.text)),
  );

  // 1. Detect accidental drops
  const restoredDrops = prevBullets.filter(
    (prev) => !currentCanonicals.has(normalizeCanonicalText(prev.text)),
  );

  // 2. Inspect newly added lines: enforce Re-add Guard and provenance stamping
  const blockedReadds: ParsedMemoryLine[] = [];
  const archivedLines: string[] = [];
  const addedLines: ParsedMemoryLine[] = [];
  const outputRawLines: string[] = [];
  let changed = false;

  for (const line of currentLines) {
    const canon = line.isBullet && line.text.length > 0 ? normalizeCanonicalText(line.text) : null;
    if (!canon || prevCanonicals.has(canon)) {
      outputRawLines.push(line.raw);
      continue;
    }

    const blockedBy = findBlockingTombstone(line, canon, activeTombstones, ownerPrompt);
    if (blockedBy) {
      blockedReadds.push(line);
      archivedLines.push(
        formatMemoryLine({
          date: line.date ?? todayIsoDate(now),
          kind: line.kind,
          text: `${line.text} [blocked-readd: ${blockedBy.reason}]`,
          source: line.source ?? sourceLabel,
        }),
      );
      changed = true;
      continue;
    }

    const stamped = stampProvenanceIfNeeded(line, sourceLabel, now);
    outputRawLines.push(stamped.raw);
    addedLines.push(stamped.entry);
    changed = changed || stamped.stamped;
  }

  // Re-insert any accidentally dropped lines at the end of the bullet section
  if (restoredDrops.length > 0) {
    changed = true;
    while (outputRawLines.length > 0 && outputRawLines[outputRawLines.length - 1] === "") {
      outputRawLines.pop();
    }
    for (const dropped of restoredDrops) {
      outputRawLines.push(dropped.raw);
    }
  }

  const nextMarkdown = `${outputRawLines.join("\n").replace(/\n+$/, "")}\n`;
  changed = changed || nextMarkdown !== currentMarkdown;

  return {
    nextMarkdown: changed ? nextMarkdown : currentMarkdown,
    changed,
    restoredDrops,
    blockedReadds,
    archivedLines,
    addedLines,
  };
}
