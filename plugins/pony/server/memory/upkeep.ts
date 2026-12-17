import crypto from "node:crypto";
import type { MemoryTidyUpOp } from "../../shared/contracts.js";
import {
  containsSecret,
  formatMemoryLine,
  parseMemoryDocument,
  todayIsoDate,
  type ParsedMemoryLine,
} from "../../shared/memory-lines.js";

/**
 * Deterministic status-line patterns (Orca `statusMigrationPlan` parity).
 * Lines matching >= 2 transient operational markers (and NOT marked as protected rules)
 * are moved out of MEMORY.md into `memory/journal/YYYY-MM.md` without spending any LLM tokens.
 */
const TRANSIENT_STATUS_MARKERS: readonly RegExp[] = [
  /\bPR\s*#\d+\b/i,
  /\b[0-9a-f]{7,40}\b/,
  /\b(dispatch_|ctx_|turn_|run_)[a-z0-9_-]+\b/i,
  /\bround\s+\d+\b/i,
  /\bitem\s*#\d+\b/i,
  /\b(pending|waiting|in progress|ci green|ci failing|merged|deployed|retrying)\b/i,
];

export interface StatusMigrationPlan {
  remainingMarkdown: string;
  migratedLines: ParsedMemoryLine[];
}

export function planDeterministicStatusMigration(markdown: string): StatusMigrationPlan {
  const lines = parseMemoryDocument(markdown);
  const kept: string[] = [];
  const migratedLines: ParsedMemoryLine[] = [];

  for (const line of lines) {
    if (!line.isBullet || line.protectedRule || !line.date) {
      kept.push(line.raw);
      continue;
    }
    let markerHits = 0;
    for (const marker of TRANSIENT_STATUS_MARKERS) {
      if (marker.test(line.text)) markerHits += 1;
    }
    if (markerHits >= 2) {
      migratedLines.push(line);
    } else {
      kept.push(line.raw);
    }
  }

  const remainingMarkdown = `${kept.join("\n").replace(/\n+$/, "")}\n`;
  return { remainingMarkdown, migratedLines };
}

export interface SnapshotLineRef {
  ref: string; // e.g. "L12#a3f9"
  lineNumber: number;
  hash: string;
  parsed: ParsedMemoryLine;
}

export function hashMemoryLine(raw: string): string {
  return crypto.createHash("sha256").update(raw.trim()).digest("hex").slice(0, 4);
}

export function buildHashedSnapshot(markdown: string): {
  rendered: string;
  refs: Map<string, SnapshotLineRef>;
} {
  const lines = parseMemoryDocument(markdown);
  const refs = new Map<string, SnapshotLineRef>();
  const renderedRows: string[] = [];

  for (const parsed of lines) {
    if (!parsed.isBullet || parsed.text.length === 0) continue;
    const hash = hashMemoryLine(parsed.raw);
    const ref = `L${parsed.lineNumber}#${hash}`;
    const entry: SnapshotLineRef = { ref, lineNumber: parsed.lineNumber, hash, parsed };
    refs.set(ref, entry);
    renderedRows.push(`${ref} | ${parsed.raw}`);
  }

  return { rendered: renderedRows.join("\n"), refs };
}

export function buildTidyUpOpsPrompt(input: {
  scopeLabel: string;
  hashedSnapshot: string;
  existingTopics: string[];
}): string {
  const topicList =
    input.existingTopics.length > 0 ? input.existingTopics.join(", ") : "(none yet)";
  return [
    `You are performing a read-only, zero-tool Memory Tidy-up pass for ${input.scopeLabel}.`,
    "Output ONLY a valid JSON array of operations. Never invent or rewrite new facts.",
    "Allowed operations:",
    '1. {"op":"merge","keepLine":"L<n>#<hash>","dropLines":["L<m>#<hash>"],"reason":"duplicate"}',
    '2. {"op":"retire","line":"L<n>#<hash>","reason":"stale"|"done"|"wrong"|"not-a-lesson"}',
    '3. {"op":"demote","lines":["L<n>#<hash>"],"topic":"<slug>","summaryLine":"optional concise index line"}',
    "Hard rules:",
    "- Never touch undated lines or Rule:/Prefers:/Decided: lines.",
    "- Keep total net loss <= 25% of index lines.",
    `- Existing topic files: ${topicList}`,
    "- If no cleanup is needed, return [].",
    "",
    "Current MEMORY.md snapshot:",
    "```",
    input.hashedSnapshot,
    "```",
  ].join("\n");
}

export interface AppliedTidyUpPlan {
  nextMarkdown: string;
  topicAppends: Map<string, string[]>;
  archiveAppends: string[];
  tombstones: Array<{ text: string; reason: string }>;
  appliedCount: number;
  skippedCount: number;
}

const MAX_NET_LOSS_RATIO = 0.25;
const SAFE_TOPIC_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/;

/**
 * Applies Orca v2 Ops JSON array deterministically with strict safety invariants:
 * - Unknown/mismatched `L<n>#<hash>` references are skipped individually.
 * - Protected lines (undated, Rule/Prefers/Decided, strong rule wording) cannot be retired or dropped.
 * - Net bullet loss cannot exceed 25% of original bullet count (rounded up, min 1 when >= 4 lines).
 * - Secrets are rejected from any generated summary/topic content.
 */
interface TidyUpState {
  refs: Map<string, SnapshotLineRef>;
  maxRemovals: number;
  linesToRemove: Set<number>;
  linesToAppend: string[];
  topicAppends: Map<string, string[]>;
  archiveAppends: string[];
  tombstones: Array<{ text: string; reason: string }>;
  now: Date;
}

function canRemoveMore(state: TidyUpState, additional: number): boolean {
  return state.linesToRemove.size + additional - state.linesToAppend.length <= state.maxRemovals;
}

function applyRetireOp(state: TidyUpState, op: Extract<MemoryTidyUpOp, { op: "retire" }>): boolean {
  const target = state.refs.get(op.line);
  if (
    !target ||
    target.parsed.protectedRule ||
    state.linesToRemove.has(target.lineNumber) ||
    !canRemoveMore(state, 1)
  ) {
    return false;
  }
  state.linesToRemove.add(target.lineNumber);
  state.archiveAppends.push(
    formatMemoryLine({
      date: todayIsoDate(state.now),
      kind: target.parsed.kind,
      text: `${target.parsed.text} [retired: ${op.reason}]`,
      source: target.parsed.source ?? "tidy-up",
    }),
  );
  state.tombstones.push({ text: target.parsed.text, reason: `tidy:${op.reason}` });
  return true;
}

function applyMergeOp(state: TidyUpState, op: Extract<MemoryTidyUpOp, { op: "merge" }>): boolean {
  const keep = state.refs.get(op.keepLine);
  if (!keep || state.linesToRemove.has(keep.lineNumber)) {
    return false;
  }
  const drops: SnapshotLineRef[] = [];
  for (const dropRef of op.dropLines) {
    const drop = state.refs.get(dropRef);
    if (
      !drop ||
      drop.lineNumber === keep.lineNumber ||
      drop.parsed.protectedRule ||
      state.linesToRemove.has(drop.lineNumber)
    ) {
      return false;
    }
    drops.push(drop);
  }
  if (drops.length === 0 || !canRemoveMore(state, drops.length)) {
    return false;
  }
  for (const drop of drops) {
    state.linesToRemove.add(drop.lineNumber);
    state.archiveAppends.push(
      formatMemoryLine({
        date: todayIsoDate(state.now),
        kind: drop.parsed.kind,
        text: `${drop.parsed.text} [merged into ${keep.ref}]`,
        source: drop.parsed.source ?? "tidy-up",
      }),
    );
    state.tombstones.push({ text: drop.parsed.text, reason: "tidy:merged" });
  }
  return true;
}

function applyDemoteOp(state: TidyUpState, op: Extract<MemoryTidyUpOp, { op: "demote" }>): boolean {
  const topic = op.topic
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");
  if (!SAFE_TOPIC_RE.test(topic)) return false;

  const targets: SnapshotLineRef[] = [];
  for (const lineRef of op.lines) {
    const found = state.refs.get(lineRef);
    if (!found || found.parsed.protectedRule || state.linesToRemove.has(found.lineNumber)) {
      return false;
    }
    targets.push(found);
  }
  const netDelta = targets.length - (op.summaryLine ? 1 : 0);
  if (
    targets.length === 0 ||
    (op.summaryLine && containsSecret(op.summaryLine)) ||
    (netDelta > 0 && !canRemoveMore(state, netDelta))
  ) {
    return false;
  }

  const bucket = state.topicAppends.get(topic) ?? [];
  for (const target of targets) {
    state.linesToRemove.add(target.lineNumber);
    bucket.push(target.parsed.raw);
  }
  state.topicAppends.set(topic, bucket);

  if (op.summaryLine?.trim()) {
    state.linesToAppend.push(
      formatMemoryLine({
        date: todayIsoDate(state.now),
        kind: "fact",
        text: `${op.summaryLine.trim()} (see memory/${topic}.md)`,
        source: "tidy-up",
      }),
    );
  }
  return true;
}

export function applyMemoryTidyUpOps(
  markdown: string,
  ops: MemoryTidyUpOp[],
  now = new Date(),
): AppliedTidyUpPlan {
  const { refs } = buildHashedSnapshot(markdown);
  const allLines = parseMemoryDocument(markdown);
  const totalBullets = refs.size;
  const maxRemovals =
    totalBullets < 4
      ? Math.min(1, totalBullets)
      : Math.max(1, Math.floor(totalBullets * MAX_NET_LOSS_RATIO));

  const state: TidyUpState = {
    refs,
    maxRemovals,
    linesToRemove: new Set<number>(),
    linesToAppend: [],
    topicAppends: new Map<string, string[]>(),
    archiveAppends: [],
    tombstones: [],
    now,
  };

  let appliedCount = 0;
  let skippedCount = 0;
  for (const op of ops) {
    let applied = false;
    if (op.op === "retire") applied = applyRetireOp(state, op);
    else if (op.op === "merge") applied = applyMergeOp(state, op);
    else if (op.op === "demote") applied = applyDemoteOp(state, op);
    if (applied) appliedCount += 1;
    else skippedCount += 1;
  }

  const outLines = allLines
    .filter((line) => !state.linesToRemove.has(line.lineNumber))
    .map((line) => line.raw);
  while (outLines.length > 0 && outLines[outLines.length - 1] === "") {
    outLines.pop();
  }
  outLines.push(...state.linesToAppend);

  return {
    nextMarkdown: `${outLines.join("\n").replace(/\n+$/, "")}\n`,
    topicAppends: state.topicAppends,
    archiveAppends: state.archiveAppends,
    tombstones: state.tombstones,
    appliedCount,
    skippedCount,
  };
}

export function extractJsonOpsFromAgentOutput(text: string): MemoryTidyUpOp[] {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const rawJson = fenced ? fenced[1]!.trim() : trimmed;
  const start = rawJson.indexOf("[");
  const end = rawJson.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) {
    return [];
  }
  try {
    const parsed = JSON.parse(rawJson.slice(start, end + 1));
    return Array.isArray(parsed) ? (parsed as MemoryTidyUpOp[]) : [];
  } catch {
    return [];
  }
}

export function buildJournalEntryLine(input: {
  itemNumber: number;
  title: string;
  state: string;
  resolutionNote?: string;
  now?: Date;
}): string {
  const date = todayIsoDate(input.now);
  const note = input.resolutionNote?.trim() ? ` — ${input.resolutionNote.trim()}` : "";
  return `- ${date} [item #${input.itemNumber}] (${input.state}) ${input.title}${note}`;
}
