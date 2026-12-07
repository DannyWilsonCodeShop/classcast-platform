// Study Hall dates are plain calendar strings (YYYY-MM-DD) with no time zone.
// All math here is done on UTC date parts of that string, so a picked day never shifts.
export const SCHOOL_TIME_ZONE = 'America/New_York';
export const RESERVE_DATE_SESSION_KEY = 'classcast_studyhall_reserve_date';

export function isValidDateStr(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Today's date (YYYY-MM-DD) in the school's time zone, built from local date parts. */
export function getTodayInSchoolTz(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SCHOOL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Add whole days to a YYYY-MM-DD string. */
export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function isWeekend(dateStr: string): boolean {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

/** Same day if it is a weekday, otherwise the following Monday. */
export function ensureSchoolDay(dateStr: string): string {
  let out = dateStr;
  while (isWeekend(out)) out = addDays(out, 1);
  return out;
}

/** Next weekday after dateStr (direction 1) or previous weekday (direction -1). */
export function stepSchoolDay(dateStr: string, direction: 1 | -1): string {
  let out = addDays(dateStr, direction);
  while (isWeekend(out)) out = addDays(out, direction);
  return out;
}

/** e.g. "Friday, November 20" (or with year: "Friday, November 20, 2026"). */
export function formatLongDate(dateStr: string, withYear = false): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
  });
}

/** e.g. "Nov 20". */
export function formatShortDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  });
}

// Reservation date lives in sessionStorage only (cleared when the tab/browser closes).
export function readSessionReserveDate(): string {
  try {
    const v = window.sessionStorage.getItem(RESERVE_DATE_SESSION_KEY);
    return isValidDateStr(v) ? v : '';
  } catch {
    return '';
  }
}

export function writeSessionReserveDate(value: string): void {
  try {
    if (value) window.sessionStorage.setItem(RESERVE_DATE_SESSION_KEY, value);
    else window.sessionStorage.removeItem(RESERVE_DATE_SESSION_KEY);
  } catch {
    /* storage unavailable: date just stays in memory */
  }
}
