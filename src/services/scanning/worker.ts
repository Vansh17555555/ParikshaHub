import { and, eq, sql } from 'drizzle-orm';
import { db, rows } from '../../shared/db';
import { emit } from '../../shared/events';
import { every, startWorker } from '../../shared/service';
import { enqueue, work } from '../../shared/queue';
import { get } from '../../shared/storage';
import { chaosDelay } from '../../shared/chaos';
import { readSheet } from '../../domain/sheet';
import { sheets } from './schema';

async function ingest({ sheetId }: { sheetId: string }) {
  const [s] = await db().select().from(sheets).where(and(eq(sheets.sheetId, sheetId), eq(sheets.status, 'RECEIVED')));
  if (!s) return;
  const image = await get(s.imageKey); // a storage failure here is temporary and retried
  await chaosDelay('ingest');
  let read: ReturnType<typeof readSheet> | null = null, damaged = '';
  try { read = readSheet(image); } catch (e: any) { damaged = e.message; } // permanent: never retried

  await db().transaction(async (tx) => {
    const [cur] = await tx.select().from(sheets).where(eq(sheets.sheetId, sheetId)).for('update');
    if (cur.status !== 'RECEIVED') return;
    const set = (v: Partial<typeof sheets.$inferInsert>) => tx.update(sheets).set(v).where(eq(sheets.sheetId, sheetId));
    if (!read) {
      await set({ status: 'REJECTED', reason: damaged });
      await emit(tx, 'SheetRejected', { sheetId, reason: damaged, hubId: s.hubId });
      return;
    }
    let reason = read.readable ? '' : read.reason;
    if (read.readable) {
      const other = await rows(sql`SELECT 1 FROM sheets WHERE applicant_id = ${read.applicantId} AND status = 'ACCEPTED'`, tx);
      if (other.length) reason = `a different sheet for ${read.applicantId} was already accepted`;
    }
    if (!read.readable || reason) {
      await set({ status: 'REVIEW', reason, answers: read.answers, applicantId: read.readable ? read.applicantId : null });
      await emit(tx, 'SheetNeedsReview', { sheetId, reason });
    } else {
      // The partial unique index makes a concurrent second sheet fail here; the retry sends it to review.
      await set({ status: 'ACCEPTED', applicantId: read.applicantId, answers: read.answers });
      await emit(tx, 'SheetIngested', { sheetId, applicantId: read.applicantId, answers: read.answers, imageKey: s.imageKey });
    }
  });
}

void startWorker('scanning', () => {
  work('ingest', 8, ingest);
  every(3000, async () => {
    const due = await db().select({ id: sheets.sheetId }).from(sheets).where(eq(sheets.status, 'RECEIVED')).limit(1000);
    await enqueue('ingest', due.map((d) => ({ id: d.id, data: { sheetId: d.id } })));
  });
});
