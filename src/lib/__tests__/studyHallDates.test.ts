import {
  getTodayInSchoolTz, formatLongDate, formatShortDate, isValidDateStr,
  addDays, ensureSchoolDay, stepSchoolDay,
} from '../studyHallDates';

describe('studyHallDates', () => {
  it('uses New York local date in the evening (UTC is already tomorrow)', () => {
    // Nov 20 2026, 9:10 PM EST = Nov 21 02:10 UTC
    expect(getTodayInSchoolTz(new Date('2026-11-21T02:10:00Z'))).toBe('2026-11-20');
  });
  it('switches at New York midnight', () => {
    expect(getTodayInSchoolTz(new Date('2026-11-20T05:01:00Z'))).toBe('2026-11-20');
    expect(getTodayInSchoolTz(new Date('2026-11-20T04:59:00Z'))).toBe('2026-11-19');
  });
  it('handles daylight time', () => {
    // 11 PM EDT July 1 = 03:00 UTC July 2
    expect(getTodayInSchoolTz(new Date('2026-07-02T03:00:00Z'))).toBe('2026-07-01');
  });
  it('formats without shifting the day', () => {
    expect(formatLongDate('2026-11-20')).toBe('Friday, November 20');
    expect(formatLongDate('2026-11-20', true)).toBe('Friday, November 20, 2026');
    expect(formatShortDate('2026-11-20')).toBe('Nov 20');
  });
  it('validates date strings', () => {
    expect(isValidDateStr('2026-11-20')).toBe(true);
    expect(isValidDateStr('2026-02-30')).toBe(false);
    expect(isValidDateStr('')).toBe(false);
    expect(isValidDateStr('2026-11-20T00:00:00Z')).toBe(false);
    expect(isValidDateStr(undefined)).toBe(false);
  });
  it('does date math on calendar days and skips weekends', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(ensureSchoolDay('2026-11-21')).toBe('2026-11-23');
    expect(ensureSchoolDay('2026-11-20')).toBe('2026-11-20');
    expect(stepSchoolDay('2026-11-20', 1)).toBe('2026-11-23');
    expect(stepSchoolDay('2026-11-23', -1)).toBe('2026-11-20');
  });
});
