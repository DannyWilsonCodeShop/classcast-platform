// Command classes are stubbed (jsdom lacks TextDecoder needed by the real SDK); the fake client reads cmd.input.
jest.mock('@aws-sdk/lib-dynamodb', () => {
  const mk = (n: string) => ({ [n]: class { input: any; constructor(i: any) { this.input = i; } } })[n];
  return { ScanCommand: mk('ScanCommand'), GetCommand: mk('GetCommand'), TransactWriteCommand: mk('TransactWriteCommand') };
});

import { stepSchoolDay } from '../studyHallDates';
import {
  createReservation,
  updateReservation,
  deleteReservation,
  normalizeName,
  sameStudent,
  lockIdsFor,
  findNextAvailableDate,
  notSchoolDayMessage,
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

const rowsOf = (c: ReturnType<typeof makeClient>) => [...c.table.values()].filter(i => !isLockId(i.pulloutId));

describe('createReservation', () => {
  it('books exactly the requested date and writes the row plus its lock', async () => {
    const c = makeClient();
    const a = await createReservation(c, req());
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.pullout.pulloutDate).toBe('2026-11-18');
    expect(c.table.size).toBe(2);
  });

  it('second teacher is blocked with 409 naming the first teacher and date; no row is created', async () => {
    const c = makeClient();
    await createReservation(c, req({ studentName: 'Eulos Hunter', pulloutDate: '2026-12-10', requestedByName: 'Mr. Wilson' }));
    const before = c.table.size;
    const b = await createReservation(c, req({ studentName: 'Eulos Hunter', pulloutDate: '2026-12-10', requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok).toBe(false);
    if (b.ok) return;
    expect(b.status).toBe(409);
    if (b.status !== 409) return;
    expect(b.message).toBe('Eulos Hunter is already booked by Mr. Wilson for Thursday, December 10.');
    expect(b.conflict).toEqual({ date: '2026-12-10', teacher: 'Mr. Wilson' });
    expect(c.table.size).toBe(before);
    expect(rowsOf(c)).toHaveLength(1);
    expect(rowsOf(c)[0].pulloutDate).toBe('2026-12-10');
  });

  it('treats name variants as the same student', async () => {
    const c = makeClient();
    await createReservation(c, req({ studentName: 'Ana Lopez' }));
    const b = await createReservation(c, req({ studentName: '  ana   LOPEZ ', requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok).toBe(false);
  });

  it('suggests the next available day, skipping weekends and days already booked, without reserving it', async () => {
    const c = makeClient();
    await createReservation(c, req({ pulloutDate: '2026-11-19' })); // Thu
    await createReservation(c, req({ pulloutDate: '2026-11-20' })); // Fri
    const r = await createReservation(c, req({ pulloutDate: '2026-11-19', requestedBy: 't3', requestedByName: 'Mrs. Kim' }));
    expect(r.ok).toBe(false);
    if (r.ok || r.status !== 409) throw new Error('expected 409');
    expect(r.nextAvailableDate).toBe('2026-11-23'); // Monday: Fri booked, weekend skipped
    expect(rowsOf(c).map(i => i.pulloutDate).sort()).toEqual(['2026-11-19', '2026-11-20']);
  });

  it('omits nextAvailableDate when nothing is free within the look-ahead', async () => {
    const c = makeClient();
    let d = '2026-11-18';
    const dates: string[] = [d];
    for (let i = 0; i < 20; i++) { d = stepSchoolDay(d, 1); dates.push(d); }
    for (const date of dates) await createReservation(c, req({ pulloutDate: date }));
    const r = await createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    if (r.ok || r.status !== 409) throw new Error('expected 409');
    expect(r.nextAvailableDate).toBeUndefined();
  });

  it('findNextAvailableDate matches by studentId and ignores other students', async () => {
    const c = makeClient();
    await createReservation(c, req({ studentName: 'Ana L', studentId: '7', pulloutDate: '2026-11-19' }));
    await createReservation(c, req({ studentName: 'Someone Else', pulloutDate: '2026-11-19' }));
    expect(await findNextAvailableDate(c, { studentName: 'Ana Lopez', studentId: '7' }, '2026-11-18')).toBe('2026-11-20');
  });

  it('rejects a weekend date with a 400 and creates nothing', async () => {
    const c = makeClient();
    const r = await createReservation(c, req({ pulloutDate: '2026-12-12' }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.status).toBe(400);
    expect(r.message).toBe('December 12 is a Saturday. Choose a school day.');
    expect(notSchoolDayMessage('2026-12-13')).toBe('December 13 is a Sunday. Choose a school day.');
    expect(c.table.size).toBe(0);
  });

  it('concurrent requests: the loser of the lock race gets the 409 and nothing is moved', async () => {
    const c = makeClient();
    const realSend = c.send.getMockImplementation()!;
    let scans = 0;
    // Both first scans see an empty day, then both try to write.
    c.send.mockImplementation(async (cmd: any) => {
      if (cmd.constructor.name === 'ScanCommand' && scans++ < 2) return { Items: [] };
      return realSend(cmd);
    });
    const [a, b] = await Promise.all([
      createReservation(c, req({ requestedByName: 'Ms. Smith' })),
      createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' })),
    ]);
    const results = [a, b];
    expect(results.filter(r => r.ok)).toHaveLength(1);
    const loser = results.find(r => !r.ok)!;
    if (loser.ok || loser.status !== 409) throw new Error('expected 409');
    expect(loser.nextAvailableDate).toBe('2026-11-19');
    expect(rowsOf(c)).toHaveLength(1);
    expect(rowsOf(c)[0].pulloutDate).toBe('2026-11-18');
  });

  it('bulk: a conflict for one student does not stop the others (caller loops createReservation)', async () => {
    const c = makeClient();
    await createReservation(c, req({ studentName: 'Bo Chen', requestedByName: 'Mr. Wilson' }));
    const out = [];
    for (const name of ['Ana Lopez', 'Bo Chen', 'Cy Diaz']) {
      out.push(await createReservation(c, req({ studentName: name, requestedBy: 't2', requestedByName: 'Mr. Jones' })));
    }
    expect(out.map(r => r.ok)).toEqual([true, false, true]);
    expect(rowsOf(c)).toHaveLength(3);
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

  it('edit onto a weekend is rejected instead of moved to Monday', async () => {
    const c = makeClient();
    const a = await createReservation(c, req());
    if (!a.ok) throw new Error('setup');
    const r = await updateReservation(c, { pulloutId: a.pullout.pulloutId, pulloutDate: '2026-11-21' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.invalidDate).toBe(true);
    expect(c.table.get(a.pullout.pulloutId).pulloutDate).toBe('2026-11-18');
  });

  it('edit to a free date moves the reservation and its locks; the old date is free again', async () => {
    const c = makeClient();
    const a = await createReservation(c, req());
    if (!a.ok) throw new Error('setup');
    const r = await updateReservation(c, { pulloutId: a.pullout.pulloutId, pulloutDate: '2026-11-19' });
    expect(r.ok).toBe(true);
    const b = await createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok).toBe(true);
  });

  it('delete releases the lock so the student can be re-booked the same day', async () => {
    const c = makeClient();
    const a = await createReservation(c, req());
    if (!a.ok) throw new Error('setup');
    await deleteReservation(c, a.pullout.pulloutId);
    expect(c.table.size).toBe(0);
    const b = await createReservation(c, req({ requestedBy: 't2', requestedByName: 'Mr. Jones' }));
    expect(b.ok).toBe(true);
  });
});
