import type { MemoryFactKind } from "./contracts.js";

export const MEMORY_INDEX_LINE_CAP = 200;
export const MEMORY_SOURCE_SEPARATOR = " · from: ";

export interface ParsedMemoryLine {
  raw: string;
  lineNumber: number;
  isBullet: boolean;
  date: string | null;
  kind: MemoryFactKind;
  text: string;
  source: string | null;
  protectedRule: boolean;
}

const BULLET_RE = /^-\s+(.*)$/;
const DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})\s+(.*)$/;
const KIND_PREFIX_RE = /^(Rule|Prefers|Preference|Decided|Decision|Lesson|Fact):\s*(.*)$/i;
const PROTECTED_RULE_WORDS_RE =
  /\b(always|never|must|must not|do not|don't|from now on|strictly|forbidden)\b/i;

export function todayIsoDate(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Defuses forged provenance separators inside agent-authored fact text (Orca parity).
 */
export function defuseMemoryText(text: string): string {
  return text
    .replace(/\r?\n+/g, " ")
    .replaceAll(MEMORY_SOURCE_SEPARATOR, " - from: ")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .trim();
}

export function formatKindPrefix(kind: MemoryFactKind): string {
  switch (kind) {
    case "rule":
      return "Rule: ";
    case "preference":
      return "Prefers: ";
    case "decision":
      return "Decided: ";
    case "lesson":
      return "Lesson: ";
    case "fact":
      return "";
  }
}

export function formatMemoryLine(input: {
  date?: string;
  kind?: MemoryFactKind;
  text: string;
  source?: string | null;
}): string {
  const date = input.date ?? todayIsoDate();
  const cleanText = defuseMemoryText(input.text);
  const existingKind = cleanText.match(KIND_PREFIX_RE);
  const prefix = existingKind ? "" : formatKindPrefix(input.kind ?? "fact");
  const provenance = input.source?.trim()
    ? `${MEMORY_SOURCE_SEPARATOR}${input.source.trim().replace(/\r?\n+/g, " ")}`
    : "";
  return `- ${date} ${prefix}${cleanText}${provenance}`;
}

export function parseMemoryLine(raw: string, lineNumber: number): ParsedMemoryLine {
  const trimmed = raw.trim();
  const bulletMatch = trimmed.match(BULLET_RE);
  if (!bulletMatch) {
    return {
      raw,
      lineNumber,
      isBullet: false,
      date: null,
      kind: "fact",
      text: trimmed,
      source: null,
      protectedRule: false,
    };
  }

  let body = bulletMatch[1]!.trim();
  let source: string | null = null;
  const sepIndex = body.lastIndexOf(MEMORY_SOURCE_SEPARATOR);
  if (sepIndex !== -1) {
    source = body.slice(sepIndex + MEMORY_SOURCE_SEPARATOR.length).trim() || null;
    body = body.slice(0, sepIndex).trim();
  }

  let date: string | null = null;
  const dateMatch = body.match(DATE_PREFIX_RE);
  if (dateMatch) {
    date = dateMatch[1]!;
    body = dateMatch[2]!.trim();
  }

  let kind: MemoryFactKind = "fact";
  const kindMatch = body.match(KIND_PREFIX_RE);
  if (kindMatch) {
    const rawKind = kindMatch[1]!.toLowerCase();
    if (rawKind === "rule") kind = "rule";
    else if (rawKind === "prefers" || rawKind === "preference") kind = "preference";
    else if (rawKind === "decided" || rawKind === "decision") kind = "decision";
    else if (rawKind === "lesson") kind = "lesson";
    else kind = "fact";
    body = kindMatch[2]!.trim();
  }

  // Orca protection rule: undated bullets, explicit Rule/Preference/Decision kinds, or strong rule wording.
  const protectedRule =
    date === null ||
    kind === "rule" ||
    kind === "preference" ||
    kind === "decision" ||
    PROTECTED_RULE_WORDS_RE.test(body);

  return {
    raw,
    lineNumber,
    isBullet: true,
    date,
    kind,
    text: body,
    source,
    protectedRule,
  };
}

export function parseMemoryDocument(markdown: string): ParsedMemoryLine[] {
  return markdown.split(/\r?\n/).map((line, index) => parseMemoryLine(line, index + 1));
}

export function extractBulletLines(markdown: string): ParsedMemoryLine[] {
  return parseMemoryDocument(markdown).filter((line) => line.isBullet && line.text.length > 0);
}

export function tokenizeForSimilarity(text: string): Set<string> {
  const normalized = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .trim();
  if (!normalized) return new Set();
  const tokens = normalized.split(/\s+/).filter((token) => token.length >= 2);
  return new Set(tokens);
}

export function jaccardSimilarity(left: string, right: string): number {
  const a = tokenizeForSimilarity(left);
  const b = tokenizeForSimilarity(right);
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function normalizeCanonicalText(text: string): string {
  return defuseMemoryText(text).toLowerCase().replace(/\s+/g, " ");
}

/**
 * Detects sensitive secret patterns so audit logs and shared packages never leak credentials.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{20,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /(api[_-]?key|secret|token|password)\s*[:=]\s*['"]?[A-Za-z0-9._\-/+]{12,}['"]?/gi,
];

export function containsSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

export function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, "[REDACTED_SECRET]");
  }
  return result;
}
