import { GetCommand, ScanCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ensureSchoolDay, stepSchoolDay } from '@/lib/studyHallDates';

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

/**
 * THE conflict policy. Today: move the student to the next school day (caller re-checks that day).
 * To switch to "block with an error", change this to `return { action: 'block' }`.
 */
export function resolveConflict(date: string): { action: 'bump'; date: string } | { action: 'block' } {
  return { action: 'bump', date: stepSchoolDay(date, 1) };
}

const teacherOf = (row: any): string => (row?.requestedByName || '').trim() || 'another teacher';

export function conflictMessage(studentName: string, c: ConflictInfo): string {
  return `${studentName} is already reserved for ${c.date} by ${c.teacher}.`;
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
  | { ok: true; pullout: any; bumped: boolean; originalDate?: string; conflicts: ConflictInfo[]; message?: string }
  | { ok: false; conflicts: ConflictInfo[]; message: string };

const MAX_DAYS = 60;

/**
 * Atomic create. Each attempt reads every row for the date, then writes the reservation and its lock
 * item(s) in ONE DynamoDB transaction; the locks are conditional puts (attribute_not_exists), so if a
 * concurrent request for the same student/date wins the race the transaction is cancelled and we
 * re-check (and, per resolveConflict, move on). A deterministic lock key per student+date was chosen
 * over a conditional put on pulloutId because the table key is the random pulloutId, and a
 * transaction keeps the lock and the row from ever diverging.
 */
export async function createReservation(client: DocClientLike, input: CreateInput): Promise<CreateResult> {
  let date = ensureSchoolDay(input.pulloutDate);
  const originalDate = date;
  const conflicts: ConflictInfo[] = [];
  const student = { studentName: input.studentName, studentId: input.studentId };

  for (let i = 0; i < MAX_DAYS; i++) {
    const rows = await listReservationsForDate(client, date);
    let conflict = findConflict(rows, student);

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
        const bumped = date !== originalDate;
        const message = bumped
          ? `${conflicts.map(c => conflictMessage(input.studentName, c)).join(' ')} Reserved for the next free school day (${date}) instead.`
          : undefined;
        return { ok: true, pullout, bumped, originalDate: bumped ? originalDate : undefined, conflicts, message };
      } catch (err) {
        if (!isConditionFailure(err)) throw err;
        // A concurrent request took a lock. Find who holds it.
        const lockRows = await listReservationsForDate(client, date);
        conflict = findConflict(lockRows, student);
        if (!conflict) {
          const holder = await getLockHolder(client, lockIdsFor(student, date));
          conflict = holder || { requestedByName: '' };
        }
      }
    }

    conflicts.push({ date, teacher: teacherOf(conflict) });
    const decision = resolveConflict(date);
    if (decision.action === 'block') {
      return { ok: false, conflicts, message: conflictMessage(input.studentName, conflicts[conflicts.length - 1]) };
    }
    date = decision.date;
  }
  throw new Error('No free school day found for student');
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
  | { ok: false; notFound?: true; conflict?: ConflictInfo; message: string };

/** Edit/move: changing the date or student must pass the same one-per-student-per-day rule (blocks, never bumps). */
export async function updateReservation(client: DocClientLike, input: UpdateInput): Promise<UpdateResult> {
  const existing = (await client.send(new GetCommand({ TableName: PULLOUTS_TABLE, Key: { pulloutId: input.pulloutId } })))?.Item;
  if (!existing || isLockId(existing.pulloutId)) return { ok: false, notFound: true, message: 'Reservation not found' };

  const next = {
    ...existing,
    pulloutDate: input.pulloutDate ? ensureSchoolDay(input.pulloutDate) : existing.pulloutDate,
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
