/**
 * Lightweight zero-dependency 5-field Cron parser (`min hour dom month dow`)
 * supporting wildcards, step syntax (`*` + `/step`), single numbers, comma lists, and `a-b` ranges.
 */

function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const result = new Set<number>();
  const parts = field.trim().split(",");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) return null;

    const [rangePart, stepPart] = trimmed.split("/");
    const step = stepPart !== undefined ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start = min;
    let end = max;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [aStr, bStr] = rangePart.split("-");
      start = Number.parseInt(aStr ?? "", 10);
      end = Number.parseInt(bStr ?? "", 10);
    } else {
      start = Number.parseInt(rangePart, 10);
      end = stepPart !== undefined ? max : start;
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      return null;
    }
    for (let v = start; v <= end; v += step) {
      result.add(v);
    }
  }
  return result.size > 0 ? result : null;
}

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

export function parseCronExpression(expr: string): ParsedCron | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseCronField(fields[0]!, 0, 59);
  const hours = parseCronField(fields[1]!, 0, 23);
  const daysOfMonth = parseCronField(fields[2]!, 1, 31);
  const months = parseCronField(fields[3]!, 1, 12);
  const rawDow = parseCronField(fields[4]!, 0, 7);
  if (!minutes || !hours || !daysOfMonth || !months || !rawDow) return null;

  const daysOfWeek = new Set<number>();
  for (const d of rawDow) {
    daysOfWeek.add(d === 7 ? 0 : d);
  }
  return { minutes, hours, daysOfMonth, months, daysOfWeek };
}

export function matchesCron(expr: string, date: Date): boolean {
  const parsed = parseCronExpression(expr);
  if (!parsed) return false;
  return (
    parsed.months.has(date.getMonth() + 1) &&
    parsed.daysOfMonth.has(date.getDate()) &&
    parsed.daysOfWeek.has(date.getDay()) &&
    parsed.hours.has(date.getHours()) &&
    parsed.minutes.has(date.getMinutes())
  );
}

export function computeNextCronDate(expr: string, after = new Date()): Date | null {
  const parsed = parseCronExpression(expr);
  if (!parsed) return null;

  const cursor = new Date(after.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  // Scan up to 366 days forward (527,040 minutes max; fast-forward hours/days when mismatched)
  const limit = after.getTime() + 366 * 86_400_000;
  while (cursor.getTime() <= limit) {
    if (!parsed.months.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.daysOfMonth.has(cursor.getDate()) || !parsed.daysOfWeek.has(cursor.getDay())) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!parsed.minutes.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
      continue;
    }
    return cursor;
  }
  return null;
}
