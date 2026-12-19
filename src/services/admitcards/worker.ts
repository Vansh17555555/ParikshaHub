import { sql } from 'drizzle-orm';
import { db, rows } from '../../shared/db';
import { emit } from '../../shared/events';
import { every, startWorker } from '../../shared/service';
import { enqueue, queue, work } from '../../shared/queue';
import { get, put } from '../../shared/storage';
import { cardToken } from '../../shared/auth';
import { chaosDelay } from '../../shared/chaos';
import { num } from '../../shared/config';
import { renderCard } from './pdf';

/** Safe to run twice or be killed anywhere: the version row is inserted once, with its event. */
async function generate({ applicantId }: { applicantId: string }) {
  const [c] = await rows(sql`SELECT c.wanted, c.issued, c.reason, i.name, i.photo_key, i.seat FROM cards c JOIN inputs i USING (applicant_id) WHERE applicant_id = ${applicantId}`);
  if (!c || c.issued >= c.wanted || !c.seat) return;
  const version: number = c.wanted;
  await chaosDelay('cards');
  const pdf = await renderCard({ applicantId, name: c.name, ...c.seat, version, token: cardToken(applicantId, version), photo: await get(c.photo_key) });
  const pdfKey = `cards/${applicantId}/v${version}.pdf`;
  await put(pdfKey, pdf, 'application/pdf');
  await db().transaction(async (tx) => {
    const [now] = await rows(sql`SELECT wanted, issued FROM cards WHERE applicant_id = ${applicantId} FOR UPDATE`, tx);
    if (now.wanted !== version || now.issued >= version) return; // inputs changed while rendering; a newer job handles it
    await tx.execute(sql`INSERT INTO card_versions (applicant_id, version, pdf_key, status) VALUES (${applicantId}, ${version}, ${pdfKey}, 'VALID')`);
    await tx.execute(sql`UPDATE cards SET issued = ${version} WHERE applicant_id = ${applicantId}`);
    await emit(tx, 'AdmitCardIssued', { applicantId, version, pdfKey, name: c.name, ...c.seat, reason: c.reason });
  });
}

/** Keeps a bounded number of jobs queued (back-pressure); the database holds the rest. */
async function feed(name: string, urgent: boolean, limit: number) {
  const counts = await queue(name).getJobCounts('waiting', 'active', 'delayed');
  if (counts.waiting >= limit / 2) return;
  const due = await rows<{ applicant_id: string; wanted: number }>(sql`
    SELECT applicant_id, wanted FROM cards WHERE issued < wanted AND urgent = ${urgent} ORDER BY applicant_id LIMIT ${limit}`);
  await enqueue(name, due.map((d) => ({ id: `${d.applicant_id}-${d.wanted}`, data: { applicantId: d.applicant_id } })));
}

void startWorker('admitcards', () => {
  work('cards-bulk', num('CARD_CONCURRENCY', 8), generate);
  work('cards-urgent', 2, generate); // its own lane, so a bulk backlog never delays it
  every(500, () => feed('cards-urgent', true, 1000));
  every(500, () => feed('cards-bulk', false, num('CARD_WINDOW', 2000)));
});
