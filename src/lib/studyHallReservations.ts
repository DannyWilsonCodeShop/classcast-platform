import { GetCommand, ScanCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { isWeekend, stepSchoolDay, formatLongDate } from '@/lib/studyHallDates';

export const PULLOUTS_TABLE = 'classcast-study-hall-pullouts';

/**
 * Lock items live in the pullouts table (no table/GSI changes). Their pulloutId starts with
 * LOCK_PREFIX, they have NO pulloutDate attribute, and every read path in
 * src/app/api/study-hall/route.ts (the only code that reads this table) excludes them
 * with isLockId / a NOT begins_with filter, so they never show up in lists, counts or exports.
 */
export const LOCK_PREFIX = 'lock#';

export interface DocClientLike {
  send: (command: any) => Promise<any>;
}

/**
 * Matching rule: two reservations are for the same student when
 *  1. both have a non-empty studentId and the ids are equal (trimmed), or
 *  2. their normalized names are equal. Normalized = trimmed, internal whitespace collapsed to one
 *     space, lower-cased ("Fatima  Carcamo " == "fatima carcamo").
 * Rule 2 applies even when only one side has a studentId, because the public page never sends one.
 */
export function normalizeName(name: unknown): string {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeId(id: unknown): string {
  return String(id ?? '').trim().toLowerCase();
}

export function isLockId(pulloutId: unknown): boolean {
  return typeof pulloutId === 'string' && pulloutId.startsWith(LOCK_PREFIX);
}

export function sameStudent(a: { studentName?: string; studentId?: string }, b: { studentName?: string; studentId?: string }): boolean {
  const ia = normalizeId(a.studentId);
  const ib = normalizeId(b.studentId);
  if (ia && ib && ia === ib) return true;
  const na = normalizeName(a.studentName);
  return !!na && na === normalizeName(b.studentName);
}

/** Lock item ids for a student on a date: always one by name, plus one by studentId when present. */
export function lockIdsFor(student: { studentName?: string; studentId?: string }, date: string): string[] {
  const ids = [`${LOCK_PREFIX}${date}#name#${normalizeName(student.studentName)}`];
  const id = normalizeId(student.studentId);
  if (id) ids.push(`${LOCK_PREFIX}${date}#id#${id}`);
  return ids;
}

/** All real reservations on a date. Fully paginated Scan (the table has no pulloutDate index). */
export async function listReservationsForDate(client: DocClientLike, date: string): Promise<any[]> {
  const items: any[] = [];
  let startKey: Record<string, any> | undefined;
  do {
    const res = await client.send(new ScanCommand({
      TableName: PULLOUTS_TABLE,
      FilterExpression: 'pulloutDate = :date AND NOT begins_with(pulloutId, :lock)',
      ExpressionAttributeValues: { ':date': date, ':lock': LOCK_PREFIX },
      ExclusiveStartKey: startKey,
    }));
    items.push(...(res.Items || []));
    startKey = res.LastEvaluatedKey;
  } while (startKey);
  return items.filter(i => !isLockId(i.pulloutId));
}

export function findConflict(rows: any[], student: { studentName?: string; studentId?: string }, excludePulloutId?: string): any | undefined {
  return rows.find(r => r.pulloutId !== excludePulloutId && sameStudent(r, student));
}

export interface ConflictInfo { date: string; teacher: string; }

const teacherOf = (row: any): string => (row?.requestedByName || '').trim() || 'another teacher';

export function conflictMessage(studentName: string, c: ConflictInfo): string {
  return `${studentName} is already booked by ${c.teacher} for ${formatLongDate(c.date)}.`;
}

/** Message for a requested date that is not a school day (never moved silently). */
export function notSchoolDayMessage(date: string): string {
  const [weekday, rest] = formatLongDate(date).split(', '); // "Saturday", "December 12"
  return `${rest} is a ${weekday}. Choose a school day.`;
}

const LOOKAHEAD_SCHOOL_DAYS = 20;

/** First school day after `date` (within a bounded look-ahead) on which the student has no reservation. Never reserves it. */
export async function findNextAvailableDate(client: DocClientLike, student: { studentName?: string; studentId?: string }, date: string): Promise<string | undefined> {
  let d = date;
  for (let i = 0; i < LOOKAHEAD_SCHOOL_DAYS; i++) {
    d = stepSchoolDay(d, 1);
    if (!findConflict(await listReservationsForDate(client, d), student)) return d;
  }
  return undefined;
}

function isConditionFailure(err: any): boolean {
  if (err?.name !== 'TransactionCanceledException') return false;
  const reasons = err.CancellationReasons;
  return !Array.isArray(reasons) || reasons.some((r: any) => r?.Code === 'ConditionalCheckFailed');
}

const lockPut = (lockId: string, ownerId: string, now: string) => ({
  Put: {
    TableName: PULLOUTS_TABLE,
    Item: { pulloutId: lockId, lockFor: ownerId, createdAt: now },
    ConditionExpression: 'attribute_not_exists(#pid)',
    ExpressionAttributeNames: { '#pid': 'pulloutId' },
  },
});

// Delete a lock only if it is ours or absent (legacy rows have no lock).
const lockDelete = (lockId: string, ownerId: string) => ({
  Delete: {
    TableName: PULLOUTS_TABLE,
    Key: { pulloutId: lockId },
    ConditionExpression: 'attribute_not_exists(#pid) OR lockFor = :owner',
    ExpressionAttributeNames: { '#pid': 'pulloutId' },
    ExpressionAttributeValues: { ':owner': ownerId },
  },
});

export interface CreateInput {
  studentName: string;
  studentId?: string;
  pulloutDate: string;
  requestedBy: string;
  requestedByName?: string;
  reason?: string;
  teamId?: string;
}

export type CreateResult =
  | { ok: true; pullout: any }
  | { ok: false; status: 400; message: string }
  | { ok: false; status: 409; conflict: ConflictInfo; message: string; nextAvailableDate?: string };

/**
 * Atomic create for exactly the requested date (never moved). Reads every row for the date, then writes
 * the reservation and its lock item(s) in ONE DynamoDB transaction; the locks are conditional puts
 * (attribute_not_exists), so a concurrent request that loses the race is cancelled and gets the same
 * 409 as a normal conflict. A deterministic lock key per student+date was chosen over a conditional put
 * on pulloutId because the table key is the random pulloutId, and a transaction keeps the lock and the
 * row from ever diverging. On conflict nothing is written; the first free school day is only suggested.
 */
export async function createReservation(client: DocClientLike, input: CreateInput): Promise<CreateResult> {
  const date = input.pulloutDate;
  if (isWeekend(date)) return { ok: false, status: 400, message: notSchoolDayMessage(date) };
  const student = { studentName: input.studentName, studentId: input.studentId };

  let conflict = findConflict(await listReservationsForDate(client, date), student);
  if (!conflict) {
    const now = new Date().toISOString();
    const pullout = {
      pulloutId: `po_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      studentName: input.studentName,
      studentId: input.studentId || '',
      pulloutDate: date,
      requestedBy: input.requestedBy,
      requestedByName: input.requestedByName || '',
      reason: input.reason || '',
      teamId: input.teamId || '',
      status: 'pending',
      createdAt: now,
    };
    try {
      await client.send(new TransactWriteCommand({
        TransactItems: [
          ...lockIdsFor(student, date).map(id => lockPut(id, pullout.pulloutId, now)),
          { Put: { TableName: PULLOUTS_TABLE, Item: pullout } },
        ],
      }));
      return { ok: true, pullout };
    } catch (err) {
      if (!isConditionFailure(err)) throw err;
      // A concurrent request took a lock. Find who holds it.
      conflict = findConflict(await listReservationsForDate(client, date), student)
        || await getLockHolder(client, lockIdsFor(student, date))
        || { requestedByName: '' };
    }
  }

  const info = { date, teacher: teacherOf(conflict) };
  const nextAvailableDate = await findNextAvailableDate(client, student, date);
  return { ok: false, status: 409, conflict: info, message: conflictMessage(input.studentName, info), nextAvailableDate };
}

async function getLockHolder(client: DocClientLike, lockIds: string[]): Promise<any | undefined> {
  for (const id of lockIds) {
    const lock = (await client.send(new GetCommand({ TableName: PULLOUTS_TABLE, Key: { pulloutId: id } })))?.Item;
    if (lock?.lockFor) {
      const row = (await client.send(new GetCommand({ TableName: PULLOUTS_TABLE, Key: { pulloutId: lock.lockFor } })))?.Item;
      if (row) return row;
    }
  }
  return undefined;
}

export interface UpdateInput { pulloutId: string; pulloutDate?: string; studentName?: string; studentId?: string; }

export type UpdateResult =
  | { ok: true; pullout: any }
  | { ok: false; notFound?: true; invalidDate?: true; conflict?: ConflictInfo; message: string };

/** Edit/move: changing the date or student must pass the same one-per-student-per-day rule (blocks, never moves). */
export async function updateReservation(client: DocClientLike, input: UpdateInput): Promise<UpdateResult> {
  const existing = (await client.send(new GetCommand({ TableName: PULLOUTS_TABLE, Key: { pulloutId: input.pulloutId } })))?.Item;
  if (!existing || isLockId(existing.pulloutId)) return { ok: false, notFound: true, message: 'Reservation not found' };

  if (input.pulloutDate && isWeekend(input.pulloutDate)) return { ok: false, invalidDate: true, message: notSchoolDayMessage(input.pulloutDate) };
  const next = {
    ...existing,
    pulloutDate: input.pulloutDate || existing.pulloutDate,
    studentName: input.studentName ?? existing.studentName,
    studentId: input.studentId ?? existing.studentId,
  };
  const oldLocks = lockIdsFor(existing, existing.pulloutDate);
  const newLocks = lockIdsFor(next, next.pulloutDate);

  const rows = await listReservationsForDate(client, next.pulloutDate);
  const conflict = findConflict(rows, next, existing.pulloutId);
  if (conflict) {
    const c = { date: next.pulloutDate, teacher: teacherOf(conflict) };
    return { ok: false, conflict: c, message: conflictMessage(next.studentName, c) };
  }

  const now = new Date().toISOString();
  try {
    await client.send(new TransactWriteCommand({
      TransactItems: [
        ...oldLocks.filter(l => !newLocks.includes(l)).map(l => lockDelete(l, existing.pulloutId)),
        ...newLocks.filter(l => !oldLocks.includes(l)).map(l => lockPut(l, existing.pulloutId, now)),
        {
          Put: {
            TableName: PULLOUTS_TABLE,
            Item: next,
            ConditionExpression: 'attribute_exists(#pid)',
            ExpressionAttributeNames: { '#pid': 'pulloutId' },
          },
        },
      ],
    }));
  } catch (err) {
    if (!isConditionFailure(err)) throw err;
    const holder = await getLockHolder(client, newLocks);
    const c = { date: next.pulloutDate, teacher: teacherOf(holder) };
    return { ok: false, conflict: c, message: conflictMessage(next.studentName, c) };
  }
  return { ok: true, pullout: next };
}

/** Delete a reservation and release its lock(s) in one transaction so the student can be re-booked. */
export async function deleteReservation(client: DocClientLike, pulloutId: string): Promise<void> {
  if (isLockId(pulloutId)) return;
  const existing = (await client.send(new GetCommand({ TableName: PULLOUTS_TABLE, Key: { pulloutId } })))?.Item;
  if (!existing) return;
  await client.send(new TransactWriteCommand({
    TransactItems: [
      ...lockIdsFor(existing, existing.pulloutDate).map(l => lockDelete(l, pulloutId)),
      { Delete: { TableName: PULLOUTS_TABLE, Key: { pulloutId } } },
    ],
  }));
}
