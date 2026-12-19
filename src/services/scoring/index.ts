import { eq, sql } from 'drizzle-orm';
import { db, rows, chunks, values, Tx } from '../../shared/db';
import { emit, emitMany } from '../../shared/events';
import { auth, h, HttpError, internal, json } from '../../shared/http';
import { startService } from '../../shared/service';
import { normalise, QuestionKey, score } from '../../domain/scoring';
import { answerKeys, candidates, objections, reviews, sheets } from './schema';

type Keys = Record<string, QuestionKey[]>;
const latestKey = async (tx: Tx) => (await tx.select().from(answerKeys).orderBy(sql`version DESC`).limit(1))[0];
const firstKey = async (tx: Tx) => (await tx.select().from(answerKeys).orderBy(answerKeys.version).limit(1))[0];
// One key change or normalisation at a time.
const lock = (tx: Tx) => tx.execute(sql`SELECT pg_advisory_xact_lock(2001)`);

/** Paid objections are decided by the final key: upheld if their question changed. */
async function decide(tx: Tx, only?: string) {
  const final = await latestKey(tx);
  if (final?.kind !== 'final') return;
  const first: Keys = (await firstKey(tx)).keys;
  const changed = (shift: number, q: number) => JSON.stringify(first[shift][q - 1]) !== JSON.stringify((final.keys as Keys)[shift][q - 1]);
  const paid = await rows<{ id: string; applicant_id: string; shift: number; question: number }>(
    sql`SELECT * FROM objections WHERE status = 'PAID' ${only ? sql`AND id = ${only}` : sql``} FOR UPDATE`, tx);
  const out = paid.map((o) => ({ objectionId: o.id, applicantId: o.applicant_id, upheld: changed(o.shift, o.question) }));
  for (const upheld of [true, false])
    for (const part of chunks(out.filter((o) => o.upheld === upheld), 1000))
      await tx.execute(sql`UPDATE objections SET status = ${upheld ? 'UPHELD' : 'REJECTED'} WHERE id IN (${sql.join(part.map((o) => sql`${o.objectionId}`), sql`, `)})`);
  await emitMany(tx, 'ObjectionDecided', out);
}

async function blockers(tx: Tx, keyVersion: number) {
  const [b] = await rows<{ unscored: number; reviews: number; total: number }>(sql`SELECT
    (SELECT count(*) FROM sheets s WHERE NOT EXISTS (SELECT 1 FROM raw_scores r WHERE r.sheet_id = s.sheet_id AND r.key_version = ${keyVersion}))::int AS unscored,
    (SELECT count(*) FROM reviews WHERE NOT resolved)::int AS reviews,
    (SELECT count(*) FROM sheets)::int AS total`, tx);
  return b;
}

async function runNormalisation() {
  return db().transaction(async (tx) => {
    await lock(tx);
    const key = await latestKey(tx);
    if (!key) throw new HttpError(409, 'no answer key');
    const b = await blockers(tx, key.version);
    // The overall mean and SD use every sheet, so one unfinished sheet blocks all shifts.
    if (b.unscored || b.reviews || !b.total) throw new HttpError(409, `not ready: ${b.unscored} unscored, ${b.reviews} waiting for review, ${b.total} sheets`);
    const data = await rows<{ sheetId: string; applicantId: string; shift: number; imageKey: string; answers: number[][]; raw: number; wrong: number }>(sql`
      SELECT s.sheet_id AS "sheetId", s.applicant_id AS "applicantId", c.shift, s.image_key AS "imageKey", s.answers, r.raw, r.wrong
      FROM sheets s JOIN candidates c ON c.applicant_id = s.applicant_id
      JOIN raw_scores r ON r.sheet_id = s.sheet_id AND r.key_version = ${key.version} ORDER BY s.sheet_id`, tx);
    const result = normalise(data);
    const [run] = await rows<{ version: number }>(sql`INSERT INTO norm_runs (key_version, total) VALUES (${key.version}, ${result.length}) RETURNING version`, tx);
    for (const part of chunks(result, 1000))
      await tx.execute(sql`INSERT INTO normalised_marks (sheet_id, norm_version, key_version, applicant_id, shift, raw, wrong, normalised)
        VALUES ${values(part.map((r) => [r.sheetId, run.version, key.version, r.applicantId, r.shift, r.raw, r.wrong, r.normalised]))}`);
    // Why marks changed since the provisional key.
    const first = await firstKey(tx);
    const parts = chunks(result, 500);
    for (let i = 0; i < parts.length; i++)
      await emit(tx, 'MarksComputed', {
        normVersion: run.version, keyVersion: key.version, keyKind: key.kind, total: result.length, chunk: i,
        rows: parts[i].map((r) => {
          const before = score(r.answers, (first.keys as Keys)[r.shift]);
          const after = score(r.answers, (key.keys as Keys)[r.shift]);
          return {
            applicantId: r.applicantId, sheetId: r.sheetId, imageKey: r.imageKey, shift: r.shift, raw: r.raw, wrong: r.wrong, normalised: r.normalised,
            provisionalRaw: before.raw,
            changes: after.perQuestion.flatMap((m, q) => (m === before.perQuestion[q] ? [] : [{ question: q + 1, from: before.perQuestion[q], to: m }])),
          };
        }),
      });
    return { normVersion: run.version, keyVersion: key.version, total: result.length };
  });
}

void startService({
  name: 'scoring',
  consumers: {
    allocation: {
      SeatAllocated: async (tx, p) => {
        await tx.insert(candidates).values({ applicantId: p.applicantId, shift: p.shift, seatVersion: p.version })
          .onConflictDoUpdate({ target: candidates.applicantId, set: { shift: p.shift, seatVersion: p.version }, setWhere: sql`${candidates.seatVersion} < ${p.version}` });
      },
    },
    scanning: {
      SheetIngested: async (tx, p) => {
        await tx.insert(sheets).values({ sheetId: p.sheetId, applicantId: p.applicantId, answers: p.answers, imageKey: p.imageKey }).onConflictDoNothing();
      },
      SheetNeedsReview: async (tx, p) => { await tx.insert(reviews).values({ sheetId: p.sheetId, resolved: false }).onConflictDoNothing(); },
      SheetResolved: async (tx, p) => {
        await tx.insert(reviews).values({ sheetId: p.sheetId, resolved: true }).onConflictDoUpdate({ target: reviews.sheetId, set: { resolved: true } });
      },
    },
    payments: {
      ObjectionFeePaid: async (tx, p) => {
        await lock(tx);
        await tx.execute(sql`UPDATE objections SET status = 'PAID' WHERE id = ${p.objectionId} AND status = 'FILED'`);
        await decide(tx, p.objectionId);
      },
    },
  },
  routes: (a) => {
    // {kind:'provisional', keys:{1:[..150],2:[..],3:[..]}} or {kind:'final', changes:[{shift,question,accept?|dropped?}]}
    a.post('/keys', auth('controller'), json, h(async (req) => db().transaction(async (tx) => {
      await lock(tx);
      const { kind, changes } = req.body ?? {};
      const previous = await latestKey(tx);
      let keys: Keys = req.body?.keys;
      if (!['provisional', 'final'].includes(kind)) throw new HttpError(400, 'kind must be provisional or final');
      if (changes) {
        if (!previous) throw new HttpError(409, 'no key to change');
        keys = structuredClone(previous.keys as Keys);
        for (const c of changes) {
          if (!keys[c.shift]?.[c.question - 1]) throw new HttpError(400, 'unknown shift or question');
          keys[c.shift][c.question - 1] = c.dropped ? { accept: [], dropped: true } : { accept: c.accept };
        }
      }
      if (![1, 2, 3].every((s) => keys?.[s]?.length === 150)) throw new HttpError(400, 'a key needs 150 questions for each of the 3 shifts');
      const [k] = await tx.insert(answerKeys).values({ kind, keys }).returning({ version: answerKeys.version });
      await emit(tx, 'KeyPublished', { version: k.version, kind });
      await decide(tx);
      return { version: k.version, kind };
    })));
    a.post('/objections', auth('applicant'), json, h(async (req) => db().transaction(async (tx) => {
      await lock(tx);
      const applicantId = req.user!.sub, question = Number(req.body?.question);
      const [c] = await tx.select().from(candidates).where(eq(candidates.applicantId, applicantId));
      if (!c?.shift || !(question >= 1 && question <= 150)) throw new HttpError(400, 'unknown candidate or question');
      if ((await latestKey(tx))?.kind !== 'provisional') throw new HttpError(409, 'objections are open only on a provisional key');
      const id = `${applicantId}-${question}`;
      const added = await tx.insert(objections).values({ id, applicantId, shift: c.shift, question }).onConflictDoNothing().returning();
      if (added.length) await emit(tx, 'ObjectionFiled', { objectionId: id, applicantId, amount: 100 });
      return { objectionId: id };
    })));
    a.post('/internal/objections', internal, json, h(async (req) => db().transaction(async (tx) => {
      await lock(tx);
      const items = req.body.items as { applicantId: string; question: number }[];
      const shift = new Map((await tx.select().from(candidates)).map((c) => [c.applicantId, c.shift!]));
      const all = items.filter((i) => shift.has(i.applicantId))
        .map((i) => ({ id: `${i.applicantId}-${i.question}`, applicantId: i.applicantId, shift: shift.get(i.applicantId)!, question: i.question }));
      const added: typeof all = [];
      for (const part of chunks(all, 1000)) {
        const ids = new Set((await tx.insert(objections).values(part).onConflictDoNothing().returning({ id: objections.id })).map((r) => r.id));
        added.push(...part.filter((p) => ids.has(p.id)));
      }
      await emitMany(tx, 'ObjectionFiled', added.map((o) => ({ objectionId: o.id, applicantId: o.applicantId, amount: 100 })));
      return { filed: added.map((o) => o.id) };
    })));
    a.get('/objections/me', auth('applicant'), h(async (req) => db().select().from(objections).where(eq(objections.applicantId, req.user!.sub))));
    a.post('/normalise', auth('controller'), h(runNormalisation));
    a.get('/status', auth('controller', 'examiner'), h(async () => {
      const key = await latestKey(db() as unknown as Tx);
      return { keyVersion: key?.version ?? 0, kind: key?.kind, ...(key ? await blockers(db() as unknown as Tx, key.version) : {}) };
    }));
    a.get('/internal/audit', internal, h(async () => ({
      sheets: await rows(sql`SELECT sheet_id AS "sheetId", applicant_id AS "applicantId" FROM sheets`),
      rawScores: await rows(sql`SELECT sheet_id AS "sheetId", key_version AS "keyVersion", raw FROM raw_scores`),
      marks: await rows(sql`SELECT sheet_id AS "sheetId", norm_version AS "normVersion", key_version AS "keyVersion" FROM normalised_marks`),
      objections: await db().select().from(objections),
      keys: await rows(sql`SELECT version, kind FROM answer_keys ORDER BY version`),
    })));
  },
});
