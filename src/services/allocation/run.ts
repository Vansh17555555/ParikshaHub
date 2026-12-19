import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, rows, chunks, values, Tx, Db } from '../../shared/db';
import { emitMany } from '../../shared/events';
import { log } from '../../shared/trace';
import { chaosDelay } from '../../shared/chaos';
import { allocate, canonical, Candidate, CentreShift } from '../../domain/allocate';

const candidateCols = sql`a.applicant_id AS id, a.prefs, a.applied_at::float8 AS "appliedAt", a.needs_ground AS "needsGround", a.needs_scribe AS "needsScribe"`;
const centreCols = sql`s.centre_id AS "centreId", c.district, s.shift, s.capacity, s.ground_capacity AS "groundCapacity", s.scribe_capacity AS "scribeCapacity", s.scribe_allocated AS "scribeTaken"`;

const openCentres = (on: Tx | Db) => rows<CentreShift>(
  sql`SELECT ${centreCols} FROM centre_shifts s JOIN centres c ON c.id = s.centre_id WHERE NOT c.cancelled`, on);

/**
 * Frees seats at cancelled centres, then seats every eligible candidate who has none.
 * Nobody else moves. One transaction, so a crash leaves the old allocation; running twice is a no-op.
 */
export async function reconcileSeats() {
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(1001)`);
    const released = await rows<{ applicant_id: string }>(
      sql`DELETE FROM allocations WHERE centre_id IN (SELECT id FROM centres WHERE cancelled) RETURNING applicant_id`, tx);
    const waiting = await rows<Candidate>(
      sql`SELECT ${candidateCols} FROM applicants a WHERE a.paid AND a.prefs IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM allocations x WHERE x.applicant_id = a.applicant_id)`, tx);
    if (!waiting.length && !released.length) return { assigned: 0, unallocated: 0 };
    const centres = await openCentres(tx);
    const taken = new Map<string, number[]>();
    for (const s of await rows<{ centre_id: string; shift: number; seat_no: number }>(sql`SELECT centre_id, shift, seat_no FROM allocations`, tx)) {
      const k = `${s.centre_id}/${s.shift}`;
      (taken.get(k) ?? taken.set(k, []).get(k)!).push(s.seat_no);
    }
    const { assigned, unallocated } = allocate(waiting, centres.map((c) => ({ ...c, takenSeats: taken.get(`${c.centreId}/${c.shift}`) })));
    await chaosDelay('allocation');

    for (const part of chunks(assigned, 1000))
      await tx.execute(sql`INSERT INTO allocations (applicant_id, centre_id, shift, seat_no, scribe)
        VALUES ${values(part.map((s) => [s.applicantId, s.centreId, s.shift, s.seatNo, s.scribe]))}`);
    await tx.execute(sql`DELETE FROM unallocated`);
    for (const part of chunks(unallocated, 1000))
      await tx.execute(sql`INSERT INTO unallocated (applicant_id, reason) VALUES ${values(part.map((u) => [u.applicantId, u.reason]))}`);

    // Every seat change gets a higher version, so consumers can ignore late events.
    const changed = [...new Set([...released.map((r) => r.applicant_id), ...assigned.map((s) => s.applicantId)])];
    const version = new Map<string, number>();
    for (const part of chunks(changed, 1000))
      for (const r of await rows<{ applicant_id: string; version: number }>(
        sql`INSERT INTO seat_versions (applicant_id, version) VALUES ${values(part.map((id) => [id, 1]))}
            ON CONFLICT (applicant_id) DO UPDATE SET version = seat_versions.version + 1 RETURNING applicant_id, version`, tx))
        version.set(r.applicant_id, r.version);
    const names = new Map((await rows<{ id: string; name: string }>(sql`SELECT id, name FROM centres`, tx)).map((c) => [c.id, c.name]));
    await emitMany(tx, 'SeatAllocated', assigned.map((s) => ({
      applicantId: s.applicantId, version: version.get(s.applicantId), centreId: s.centreId, centreName: names.get(s.centreId),
      shift: s.shift, seatNo: s.seatNo, reason: version.get(s.applicantId)! > 1 ? 'reallocation' : 'initial',
    })));
    const seated = new Set(assigned.map((s) => s.applicantId));
    await emitMany(tx, 'SeatReleased', released.filter((r) => !seated.has(r.applicant_id))
      .map((r) => ({ applicantId: r.applicant_id, version: version.get(r.applicant_id) })));
    log('seats reconciled', { released: released.length, assigned: assigned.length, unallocated: unallocated.length });
    return { assigned: assigned.length, unallocated: unallocated.length };
  });
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export async function storedSeats() {
  return rows<{ applicantId: string; centreId: string; shift: number; seatNo: number }>(
    sql`SELECT applicant_id AS "applicantId", centre_id AS "centreId", shift, seat_no AS "seatNo" FROM allocations`);
}

/** Recomputes from scratch without writing, to show the same data gives the same seats. */
export async function dryRunHash() {
  const all = await rows<Candidate>(sql`SELECT ${candidateCols} FROM applicants a WHERE a.paid AND a.prefs IS NOT NULL`);
  const centres = (await openCentres(db())).map((c) => ({ ...c, scribeTaken: 0 }));
  return hash(canonical(allocate(all, centres).assigned));
}
export const storedHash = async () => hash(canonical(await storedSeats()));
