import { sql } from 'drizzle-orm';
import { db, rows } from '../../shared/db';
import { auth, h, internal } from '../../shared/http';
import { startService } from '../../shared/service';
import { inputs, cardVersions } from './schema';
import { invalidate, progress, want } from './state';

const ensureRow = (tx: any, applicantId: string) => tx.insert(inputs).values({ applicantId }).onConflictDoNothing();

void startService({
  name: 'admitcards',
  consumers: {
    applications: {
      ApplicantRegistered: async (tx, p) => {
        await ensureRow(tx, p.applicantId);
        await tx.execute(sql`UPDATE inputs SET name = ${p.name} WHERE applicant_id = ${p.applicantId}`);
        // Never go back to an older photo, whatever order events arrive in.
        await tx.execute(sql`UPDATE inputs SET photo_key = ${p.photoKey}, photo_version = ${p.photoVersion}
          WHERE applicant_id = ${p.applicantId} AND photo_version < ${p.photoVersion}`);
      },
      PhotoUpdated: async (tx, p) => {
        await ensureRow(tx, p.applicantId);
        const changed = await rows(sql`UPDATE inputs SET photo_key = ${p.photoKey}, photo_version = ${p.photoVersion}
          WHERE applicant_id = ${p.applicantId} AND photo_version < ${p.photoVersion} RETURNING seat`, tx);
        if (changed[0]?.seat) await want(tx, p.applicantId, 'photo', true);
      },
    },
    allocation: {
      SeatAllocated: async (tx, p) => {
        await ensureRow(tx, p.applicantId);
        const seat = JSON.stringify({ centreName: p.centreName, shift: p.shift, seatNo: p.seatNo });
        const changed = await rows(sql`UPDATE inputs SET seat = ${seat}::jsonb, seat_version = ${p.version}
          WHERE applicant_id = ${p.applicantId} AND seat_version < ${p.version} RETURNING 1`, tx);
        if (changed.length) await want(tx, p.applicantId, p.reason, p.reason === 'reallocation');
      },
      SeatReleased: async (tx, p) => {
        await ensureRow(tx, p.applicantId);
        const changed = await rows(sql`UPDATE inputs SET seat = NULL, seat_version = ${p.version}
          WHERE applicant_id = ${p.applicantId} AND seat_version < ${p.version} RETURNING 1`, tx);
        const [c] = await rows<{ wanted: number }>(sql`SELECT wanted FROM cards WHERE applicant_id = ${p.applicantId} FOR UPDATE`, tx);
        if (!changed.length || !c) return;
        await tx.execute(sql`UPDATE cards SET issued = wanted WHERE applicant_id = ${p.applicantId}`);
        await invalidate(tx, p.applicantId, c.wanted);
      },
    },
  },
  routes: (a) => {
    a.post('/release', auth('controller'), h(async () => {
      await db().transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO settings (key, value) VALUES ('released', 'true') ON CONFLICT DO NOTHING`);
        await tx.execute(sql`INSERT INTO cards (applicant_id, wanted, reason)
          SELECT applicant_id, 1, 'initial' FROM inputs WHERE seat IS NOT NULL AND photo_key IS NOT NULL ON CONFLICT DO NOTHING`);
      });
      return progress();
    }));
    a.get('/progress', auth('controller', 'centre'), h(progress));
    a.get('/internal/audit', internal, h(async () => ({
      progress: await progress(),
      cards: await rows(sql`SELECT applicant_id AS "applicantId", wanted, issued, urgent, reason FROM cards`),
      versions: await db().select().from(cardVersions),
      inputs: await db().select().from(inputs),
    })));
  },
});
