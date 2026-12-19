import { eq, sql } from 'drizzle-orm';
import { db, rows } from '../../shared/db';
import { emit } from '../../shared/events';
import { auth, h, HttpError, internal, json } from '../../shared/http';
import { startService } from '../../shared/service';
import { enqueue } from '../../shared/queue';
import { applicants, centres, centreShifts } from './schema';
import { dryRunHash, storedHash, storedSeats } from './run';

const run = () => enqueue('allocation', [{ id: `run-${Date.now()}`, data: {} }]);

void startService({
  name: 'allocation',
  consumers: {
    // These arrive in any order, so each one only fills in its own columns.
    applications: {
      ApplicantRegistered: async (tx, p) => {
        const data = { prefs: p.prefs, appliedAt: p.appliedAt, needsGround: p.needsGround, needsScribe: p.needsScribe };
        await tx.insert(applicants).values({ applicantId: p.applicantId, ...data }).onConflictDoUpdate({ target: applicants.applicantId, set: data });
      },
    },
    payments: {
      FeePaid: async (tx, p) => {
        await tx.insert(applicants).values({ applicantId: p.applicantId, paid: true }).onConflictDoUpdate({ target: applicants.applicantId, set: { paid: true } });
      },
    },
  },
  routes: (a) => {
    a.post('/internal/centres', internal, json, h(async (req) => {
      for (const c of req.body.centres) {
        await db().insert(centres).values({ id: c.id, name: c.name, district: c.district }).onConflictDoNothing();
        await db().insert(centreShifts).values(c.shifts.map((s: any) => ({ centreId: c.id, ...s }))).onConflictDoNothing();
      }
    }));
    a.post('/run', auth('controller'), h(async () => { await run(); return { queued: true }; }));
    a.post('/centres/:id/cancel', auth('controller', 'centre'), h(async (req) => {
      const id = String(req.params.id);
      await db().transaction(async (tx) => {
        const [c] = await tx.select().from(centres).where(eq(centres.id, id)).for('update');
        if (!c) throw new HttpError(404, 'no such centre');
        if (c.cancelled) return;
        await tx.update(centres).set({ cancelled: true }).where(eq(centres.id, id));
        await emit(tx, 'CentreCancelled', { centreId: id });
      });
      await run(); // the worker also sweeps, in case this enqueue is lost
      return { cancelled: id };
    }));
    a.get('/centres', auth('controller', 'centre'), h(async () => rows(sql`
      SELECT c.id, c.name, c.district, c.cancelled, sum(s.capacity)::int AS capacity, sum(s.allocated)::int AS allocated
      FROM centres c JOIN centre_shifts s ON s.centre_id = c.id GROUP BY c.id ORDER BY c.id`)));
    a.get('/status', auth('controller'), h(async () => ({
      ...(await rows(sql`SELECT (SELECT count(*) FROM allocations)::int AS allocated,
        (SELECT count(*) FROM applicants WHERE paid AND prefs IS NOT NULL)::int AS eligible`))[0],
      unallocated: await rows(sql`SELECT applicant_id, reason FROM unallocated ORDER BY 1 LIMIT 100`),
      hash: await storedHash(),
    })));
    a.get('/verify', auth('controller'), h(async () => {
      const stored = await storedHash(), recomputed = await dryRunHash();
      return { stored, recomputed, identical: stored === recomputed };
    }));
    a.post('/internal/clear', internal, h(async () => {
      await db().execute(sql`DELETE FROM allocations`);
    }));
    a.get('/internal/audit', internal, h(async () => ({
      seats: await storedSeats(),
      shifts: await rows(sql`SELECT s.*, c.cancelled, c.district, (SELECT count(*) FROM allocations x WHERE x.centre_id = s.centre_id AND x.shift = s.shift)::int AS actual
        FROM centre_shifts s JOIN centres c ON c.id = s.centre_id`),
      applicants: await db().select().from(applicants),
      unallocated: await rows(sql`SELECT applicant_id, reason FROM unallocated`),
    })));
  },
});
