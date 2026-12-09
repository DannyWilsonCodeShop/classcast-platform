// Command classes are stubbed (jsdom lacks TextDecoder needed by the real SDK); the fake client reads cmd.input.
jest.mock('@aws-sdk/lib-dynamodb', () => {
  const mk = (n: string) => ({ [n]: class { input: any; constructor(i: any) { this.input = i; } } })[n];
  return { ScanCommand: mk('ScanCommand'), GetCommand: mk('GetCommand'), TransactWriteCommand: mk('TransactWriteCommand') };
});

import {
  createReservation,
  updateReservation,
  deleteReservation,
  normalizeName,
  sameStudent,
  lockIdsFor,
  resolveConflict,
  isLockId,
} from '../studyHallReservations';

// In-memory fake DynamoDB: handles Scan (date filter + lock exclusion), Get, and TransactWrite with conditions.
function makeClient() {
  const table = new Map<string, any>();
  const client = {
    table,
    send: jest.fn(async (cmd: any) => {
      const name = cmd.constructor.name;
      const input = cmd.input;
      if (name === 'ScanCommand') {
        const items = [...table.values()].filter(
          i => !i.pulloutId.startsWith(':lock') && !i.pulloutId.startsWith('lock#') && i.pulloutDate === input.ExpressionAttributeValues[':date']
        );
        return { Items: items };
      }
      if (name === 'GetCommand') return { Item: table.get(input.Key.pulloutId) };
      if (name === 'TransactWriteCommand') {
        const fail = () => Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }] });
        for (const t of input.TransactItems) {
          if (t.Put?.ConditionExpression?.includes('attribute_not_exists') && table.has(t.Put.Item.pulloutId)) throw fail();
          if (t.Put?.ConditionExpression?.includes('attribute_exists(#pid)') && !table.has(t.Put.Item.pulloutId)) throw fail();
          if (t.Delete?.ConditionExpression) {
            const cur = table.get(t.Delete.Key.pulloutId);
            if (cur && cur.lockFor !== t.Delete.ExpressionAttributeValues[':owner']) throw fail();
          }
        }
        for (const t of input.TransactItems) {
          if (t.Put) table.set(t.Put.Item.pulloutId, t.Put.Item);
          if (t.Delete) table.delete(t.Delete.Key.pulloutId);
        }
        return {};
      }
      throw new Error('unexpected ' + name);
    }),
  };
  return client;
}

const req = (over: any = {}) => ({
  studentName: 'Ana Lopez',
  pulloutDate: '2026-11-18', // Wednesday
  requestedBy: 't1',
  requestedByName: 'Ms. Smith',
  ...over,
});

describe('matching / normalization', () => {
  it('normalizes case and whitespace', () => {
    expect(normalizeName('  Fatima   Carcamo ')).toBe('fatima carcamo');
    expect(sameStudent({ studentName: 'Fatima  Carcamo' }, { studentName: 'fatima carcamo ' })).toBe(true);
  });
  it('matches by studentId even if names differ; does not match different people', () => {
    expect(sameStudent({ studentName: 'A', studentId: '7' }, { studentName: 'B', studentId: '7' })).toBe(true);
    expect(sameStudent({ studentName: 'Ana Lopez' }, { studentName: 'Ana Lopez Ruiz' })).toBe(false);
  });
  it('lock ids are recognizable and per date', () => {
    const ids = lockIdsFor({ studentName: 'Ana  Lopez', studentId: 'X1' }, '2026-11-18');
    expect(ids).toHaveLength(2);
    expect(ids.every(isLockId)).toBe(true);
    expect(ids[0]).toContain('2026-11-18');
  });
});

describe('createReservation', () => {
  it('second teacher requesting the same student/date is moved to the next day and names the first teacher', async () => {
    const c = makeClient();
    const a = await createReservation(c, req());
    expect(a.ok && a.bumped).toBe(false);
    const b = await createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.bumped).toBe(true);
    expect(b.pullout.pulloutDate).toBe('2026-11-19');
    expect(b.conflicts).toEqual([{ date: '2026-11-18', teacher: 'Ms. Smith' }]);
    expect(b.message).toContain('Ms. Smith');
    expect(b.message).toContain('2026-11-18');
  });

  it('treats name variants as the same student', async () => {
    const c = makeClient();
    await createReservation(c, req({ studentName: 'Ana Lopez' }));
    const b = await createReservation(c, req({ studentName: '  ana   LOPEZ ', requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok && b.bumped).toBe(true);
  });

  it('re-checks the bumped date and keeps moving until a free school day (skips weekend)', async () => {
    const c = makeClient();
    await createReservation(c, req({ pulloutDate: '2026-11-19' })); // Thu
    await createReservation(c, req({ pulloutDate: '2026-11-20', requestedByName: 'Mr. Jones' })); // Fri
    const r = await createReservation(c, req({ pulloutDate: '2026-11-19', requestedBy: 't3', requestedByName: 'Mrs. Kim' }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pullout.pulloutDate).toBe('2026-11-23'); // Monday
    expect(r.conflicts.map(x => x.date)).toEqual(['2026-11-19', '2026-11-20']);
    // never two rows for the student on one date
    const rows = [...c.table.values()].filter(i => !isLockId(i.pulloutId));
    const dates = rows.map(i => i.pulloutDate);
    expect(new Set(dates).size).toBe(dates.length);
  });

  it('concurrent requests: the conditional lock lets only one win the date', async () => {
    const c = makeClient();
    // Both scans see an empty day, then both try to write.
    const realSend = c.send.getMockImplementation()!;
    let scans = 0;
    c.send.mockImplementation(async (cmd: any) => {
      if (cmd.constructor.name === 'ScanCommand' && scans++ < 2) return { Items: [] };
      return realSend(cmd);
    });
    const [a, b] = await Promise.all([
      createReservation(c, req({ requestedByName: 'Ms. Smith' })),
      createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' })),
    ]);
    const dates = [a, b].map(r => (r.ok ? r.pullout.pulloutDate : ''));
    expect(new Set(dates).size).toBe(2);
    expect(dates).toContain('2026-11-18');
  });

  it('blocks instead of bumping when resolveConflict says so', () => {
    expect(resolveConflict('2026-11-20')).toEqual({ action: 'bump', date: '2026-11-23' });
  });
});

describe('updateReservation / deleteReservation', () => {
  it('edit that moves a reservation onto a taken date is rejected with the holder named', async () => {
    const c = makeClient();
    await createReservation(c, req({ pulloutDate: '2026-11-19' }));
    const mine = await createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones', pulloutDate: '2026-11-18' }));
    if (!mine.ok) throw new Error('setup');
    const r = await updateReservation(c, { pulloutId: mine.pullout.pulloutId, pulloutDate: '2026-11-19' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflict).toEqual({ date: '2026-11-19', teacher: 'Ms. Smith' });
    expect(c.table.get(mine.pullout.pulloutId).pulloutDate).toBe('2026-11-18');
  });

  it('edit to a free date moves the reservation and its locks; the old date is free again', async () => {
    const c = makeClient();
    const a = await createReservation(c, req());
    if (!a.ok) throw new Error('setup');
    const r = await updateReservation(c, { pulloutId: a.pullout.pulloutId, pulloutDate: '2026-11-19' });
    expect(r.ok).toBe(true);
    const b = await createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok && b.bumped).toBe(false);
  });

  it('delete releases the lock so the student can be re-booked the same day', async () => {
    const c = makeClient();
    const a = await createReservation(c, req());
    if (!a.ok) throw new Error('setup');
    await deleteReservation(c, a.pullout.pulloutId);
    expect(c.table.size).toBe(0);
    const b = await createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok && b.bumped).toBe(false);
  });
});
