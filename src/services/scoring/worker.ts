import { sql } from 'drizzle-orm';
import { db, rows, values, chunks } from '../../shared/db';
import { every, startWorker } from '../../shared/service';
import { enqueue, queue, work } from '../../shared/queue';
import { chaosDelay } from '../../shared/chaos';
import { num } from '../../shared/config';
import { QuestionKey, score } from '../../domain/scoring';

const BATCH = num('SCORE_BATCH', 50);

/** One batch of sheets under one key version. Re-running it inserts nothing new. */
async function scoreBatch({ keyVersion, sheetIds }: { keyVersion: number; sheetIds: string[] }) {
  const [key] = await rows<{ keys: Record<string, QuestionKey[]> }>(sql`SELECT keys FROM answer_keys WHERE version = ${keyVersion}`);
  if (!key) return;
  const list = await rows<{ sheet_id: string; answers: number[][]; shift: number }>(sql`
    SELECT s.sheet_id, s.answers, c.shift FROM sheets s JOIN candidates c ON c.applicant_id = s.applicant_id
    WHERE s.sheet_id IN (${sql.join(sheetIds.map((i) => sql`${i}`), sql`, `)})`);
  await chaosDelay('score');
  if (!list.length) return;
  const scored = list.map((s) => { const r = score(s.answers, key.keys[s.shift]); return [s.sheet_id, keyVersion, r.raw, r.wrong]; });
  await db().execute(sql`INSERT INTO raw_scores (sheet_id, key_version, raw, wrong) VALUES ${values(scored)} ON CONFLICT DO NOTHING`);
}

/** The database says what is left to score, so nothing is lost if jobs or the queue are. */
async function feed() {
  const counts = await queue('score').getJobCounts('waiting');
  if (counts.waiting > 20) return;
  const [key] = await rows<{ version: number }>(sql`SELECT max(version) AS version FROM answer_keys`);
  if (!key?.version) return;
  const due = await rows<{ sheet_id: string }>(sql`
    SELECT s.sheet_id FROM sheets s JOIN candidates c ON c.applicant_id = s.applicant_id
    WHERE NOT EXISTS (SELECT 1 FROM raw_scores r WHERE r.sheet_id = s.sheet_id AND r.key_version = ${key.version})
    ORDER BY s.sheet_id LIMIT ${BATCH * 40}`);
  await enqueue('score', chunks(due.map((d) => d.sheet_id), BATCH).map((sheetIds) => ({
    id: `k${key.version}-${sheetIds[0]}-${sheetIds.length}`, data: { keyVersion: key.version, sheetIds },
  })));
}

void startWorker('scoring', () => {
  work('score', 4, scoreBatch);
  every(500, feed);
});
