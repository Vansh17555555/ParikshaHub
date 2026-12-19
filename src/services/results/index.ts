import { and, eq, sql } from 'drizzle-orm';
import { db, rows, chunks, values, Tx } from '../../shared/db';
import { emit } from '../../shared/events';
import { auth, h, HttpError, internal, json } from '../../shared/http';
import { every, startService } from '../../shared/service';
import { redis } from '../../shared/redis';
import { now } from '../../shared/clock';
import { get } from '../../shared/storage';
import { readCardToken } from '../../shared/auth';
import { log } from '../../shared/trace';
import { rank } from '../../domain/scoring';
import { cardView, keysSeen, normRuns, people, posts, publications, reviews, sheetsSeen, staged } from './schema';

interface Pub { revision: number; publishAt: number }

/** Redis first; Postgres answers if Redis is down or empty. */
async function publications_(): Promise<Pub[]> {
  try {
    const c = await redis().get('res:pubs');
    if (c) return JSON.parse(c);
  } catch { /* fall back */ }
  return rows<Pub>(sql`SELECT revision, publish_at::float8 AS "publishAt" FROM publications ORDER BY revision`);
}

/** The one switch: a revision is visible to everyone once the system time reaches publishAt. */
const visible = async () => { const t = await now(); return (await publications_()).filter((p) => p.publishAt <= t); };

async function resultFor(applicantId: string) {
  const revs = await visible();
  if (!revs.length) throw new HttpError(404, 'results are not published yet');
  const current = revs[revs.length - 1];
  let data: any;
  try {
    const c = await redis().hget(`res:${current.revision}`, applicantId);
    if (c) data = JSON.parse(c);
  } catch { /* fall back */ }
  data ??= (await rows(sql`SELECT data FROM result_rows WHERE revision = ${current.revision} AND applicant_id = ${applicantId}`))[0]?.data;
  if (!data) throw new HttpError(404, 'no result for this roll number');
  const history = current.revision === 1 ? [] : await rows(sql`SELECT r.revision, p.reason, r.data->'normalised' AS normalised, r.data->'rank' AS rank, r.data->'post' AS post
    FROM result_rows r JOIN publications p USING (revision) WHERE r.applicant_id = ${applicantId} AND r.revision < ${current.revision} ORDER BY r.revision`);
  return { ...data, history };
}

/** The caller names the normalisation run, so a run still in flight is never replaced by an older one. */
async function publish(normVersion: number, publishAt: number | undefined, reason: string) {
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(3001)`);
    const [run] = await tx.select().from(normRuns).where(eq(normRuns.normVersion, normVersion));
    if (!run) throw new HttpError(409, 'the marks of that normalisation run have not arrived');
    const [newest] = await rows<{ v: number }>(sql`SELECT max(version) AS v FROM keys_seen`, tx);
    if (newest.v > run.keyVersion) throw new HttpError(409, 'there is a newer answer key than the one behind this run');
    const data = await tx.select().from(staged).where(eq(staged.normVersion, run.normVersion));
    const [check] = await rows<{ missing: number; open: number }>(sql`SELECT
      (SELECT count(*) FROM sheets_seen s WHERE NOT EXISTS (SELECT 1 FROM staged x WHERE x.norm_version = ${run.normVersion} AND x.sheet_id = s.sheet_id))::int AS missing,
      (SELECT count(*) FROM reviews WHERE NOT resolved)::int AS open`, tx);
    if (run.keyKind !== 'final') throw new HttpError(409, 'scores are not against the final key');
    if (data.length !== run.total) throw new HttpError(409, `marks still arriving: ${data.length}/${run.total}`);
    if (check.missing || check.open) throw new HttpError(409, `not every sheet is scored: ${check.missing} unscored, ${check.open} in review`);
    const [prev] = await tx.select().from(publications).orderBy(sql`revision DESC`).limit(1);
    if (prev && prev.normVersion >= run.normVersion) throw new HttpError(409, 'that run or a newer one is already published');
    if (prev && !prev.announced) throw new HttpError(409, 'the previous revision is not live yet');
    if (prev && !reason) throw new HttpError(400, 'a correction needs a reason');
    const revision = (prev?.revision ?? 0) + 1;

    const dob = new Map((await tx.select().from(people)).map((p) => [p.applicantId, p.dob]));
    const ranked = rank(data.map((d) => ({ ...d.data, dob: dob.get(d.applicantId) ?? '9999-99-99' })));
    // Posts are filled department by department in merit order.
    const seats = (await tx.select().from(posts).orderBy(posts.deptId)).flatMap((p) => Array.from({ length: p.vacancies }, () => p.deptId));
    const out = ranked.map(({ dob: _private, ...r }: any, i) => ({ ...r, revision, reason, post: seats[i] ?? null }));
    const at = publishAt ?? (await now());
    for (const part of chunks(out, 1000))
      await tx.execute(sql`INSERT INTO result_rows (revision, applicant_id, data) VALUES ${values(part.map((r: any) => [revision, r.applicantId, JSON.stringify(r)]))}`);
    await tx.insert(publications).values({ revision, normVersion: run.normVersion, reason: reason || 'first publication', publishAt: at });
    // Load the cache before the pointer, so nobody ever sees a half-filled revision.
    for (const part of chunks(out, 1000)) await redis().hset(`res:${revision}`, Object.fromEntries(part.map((r: any) => [r.applicantId, JSON.stringify(r)])));
    const all = await rows<Pub>(sql`SELECT revision, publish_at::float8 AS "publishAt" FROM publications ORDER BY revision`, tx);
    await redis().set('res:pubs', JSON.stringify(all));
    return { revision, publishAt: at, count: out.length };
  });
}

/** Once a revision is live, tell candidates and the departments it affects. */
async function announce() {
  const t = await now();
  await db().transaction(async (tx) => {
    const due = await rows<{ revision: number; reason: string }>(
      sql`SELECT revision, reason FROM publications WHERE NOT announced AND publish_at <= ${t} FOR UPDATE SKIP LOCKED`, tx);
    for (const p of due) {
      const load = async (rev: number) => new Map((await rows<{ data: any }>(sql`SELECT data FROM result_rows WHERE revision = ${rev}`, tx)).map((r) => [r.data.applicantId, r.data]));
      const cur = await load(p.revision), prev = await load(p.revision - 1);
      const changed = [...cur.values()].filter((r) => { const o = prev.get(r.applicantId); return !o || o.normalised !== r.normalised || o.rank !== r.rank || o.post !== r.post; });
      const parts = chunks(changed, 500);
      for (let i = 0; i < parts.length; i++)
        await emit(tx, p.revision === 1 ? 'ResultPublished' : 'ResultRevised', {
          revision: p.revision, reason: p.reason, offset: i * 500,
          rows: parts[i].map((r) => ({ applicantId: r.applicantId, normalised: r.normalised, rank: r.rank, post: r.post })),
        });
      for (const { dept_id } of await rows<{ dept_id: string }>(sql`SELECT dept_id FROM posts ORDER BY 1`, tx)) {
        const of = (m: Map<string, any>) => [...m.values()].filter((r) => r.post === dept_id).map((r) => ({ applicantId: r.applicantId, rank: r.rank, normalised: r.normalised }));
        const selected = of(cur), before = of(prev);
        const ids = new Set(selected.map((s) => s.applicantId));
        const withdrawn = before.filter((b) => !ids.has(b.applicantId)).map((b) => b.applicantId);
        if (JSON.stringify(selected) !== JSON.stringify(before))
          await emit(tx, 'SelectionChanged', { deptId: dept_id, revision: p.revision, reason: p.reason, selected, withdrawn });
      }
      await tx.execute(sql`UPDATE publications SET announced = true WHERE revision = ${p.revision}`);
      log('results are live', { revision: p.revision, changed: changed.length });
    }
  });
}

const invalidateCard = (tx: Tx, applicantId: string, upto: number) => tx.insert(cardView).values({ applicantId, invalidUpto: upto })
  .onConflictDoUpdate({ target: cardView.applicantId, set: { invalidUpto: sql`greatest(${cardView.invalidUpto}, ${upto})` } });

const cardStatus = async (applicantId: string) => {
  const [c] = await db().select().from(cardView).where(eq(cardView.applicantId, applicantId));
  return c;
};

void startService({
  name: 'results',
  consumers: {
    applications: {
      ApplicantRegistered: async (tx, p) => { await tx.insert(people).values({ applicantId: p.applicantId, name: p.name, dob: p.dob }).onConflictDoNothing(); },
    },
    scanning: {
      SheetIngested: async (tx, p) => { await tx.insert(sheetsSeen).values({ sheetId: p.sheetId }).onConflictDoNothing(); },
      SheetNeedsReview: async (tx, p) => { await tx.insert(reviews).values({ sheetId: p.sheetId, resolved: false }).onConflictDoNothing(); },
      SheetResolved: async (tx, p) => {
        await tx.insert(reviews).values({ sheetId: p.sheetId, resolved: true }).onConflictDoUpdate({ target: reviews.sheetId, set: { resolved: true } });
      },
    },
    scoring: {
      KeyPublished: async (tx, p) => { await tx.insert(keysSeen).values({ version: p.version }).onConflictDoNothing(); },
      MarksComputed: async (tx, p) => {
        await tx.insert(normRuns).values({ normVersion: p.normVersion, keyVersion: p.keyVersion, keyKind: p.keyKind, total: p.total }).onConflictDoNothing();
        await tx.insert(staged).values(p.rows.map((r: any) => ({
          normVersion: p.normVersion, applicantId: r.applicantId, sheetId: r.sheetId, data: { ...r, keyVersion: p.keyVersion, normVersion: p.normVersion },
        }))).onConflictDoNothing();
      },
    },
    admitcards: {
      AdmitCardIssued: async (tx, p) => {
        await tx.insert(cardView).values({ applicantId: p.applicantId, current: p.version, data: p })
          .onConflictDoUpdate({ target: cardView.applicantId, set: { current: p.version, data: p }, setWhere: sql`${cardView.current} < ${p.version}` });
      },
      AdmitCardInvalidated: async (tx, p) => { await invalidateCard(tx, p.applicantId, p.version); },
    },
  },
  routes: (a) => {
    a.post('/internal/posts', internal, json, h(async (req) => { await db().insert(posts).values(req.body.posts).onConflictDoNothing(); }));
    a.post('/publications', auth('controller'), json, h(async (req) => {
      const normVersion = Number(req.body?.normVersion);
      if (!normVersion) throw new HttpError(400, 'normVersion is required (returned by normalise)');
      return publish(normVersion, req.body.publishAt ? new Date(req.body.publishAt).getTime() : undefined, String(req.body.reason ?? ''));
    }));
    a.get('/publications', auth('controller'), h(async () => db().select().from(publications).orderBy(publications.revision)));
    a.get('/me', auth('applicant'), h(async (req) => resultFor(req.user!.sub)));
    a.get('/me/sheet', auth('applicant'), h(async (req, res) => {
      const r = await resultFor(req.user!.sub); // only after publication
      res.type('png').send(await get(r.imageKey));
    }));
    a.get('/department', auth('department'), h(async (req) => {
      const revs = await visible();
      if (!revs.length) throw new HttpError(404, 'results are not published yet');
      const revision = revs[revs.length - 1].revision;
      return { revision, selected: await rows(sql`SELECT applicant_id, data->'rank' AS rank, data->'normalised' AS normalised
        FROM result_rows WHERE revision = ${revision} AND data->>'post' = ${req.user!.sub} ORDER BY 2`) };
    }));
    // Admit card status and download come from this read model, not from the admit card service.
    a.get('/cards/me', auth('applicant'), h(async (req) => {
      const c = await cardStatus(req.user!.sub);
      if (!c) return { status: 'not ready yet' };
      if (c.current > c.invalidUpto) return { status: 'ready', version: c.current, centre: c.data.centreName, shift: c.data.shift, seatNo: c.data.seatNo };
      return { status: 'being regenerated or withdrawn', invalidVersion: c.invalidUpto };
    }));
    a.get('/cards/me/pdf', auth('applicant'), h(async (req, res) => {
      const c = await cardStatus(req.user!.sub);
      if (!c || c.current <= c.invalidUpto) throw new HttpError(404, 'no valid card right now');
      res.type('pdf').send(await get(c.data.pdfKey));
    }));
    // Public QR check. Shows the minimum needed to check a card at the door.
    a.get('/verify/:token', h(async (req) => {
      const t = readCardToken(String(req.params.token));
      if (!t) return { valid: false, reason: 'not a card issued by the board' };
      const c = await cardStatus(t.applicantId);
      if (!c || c.current !== t.version || t.version <= c.invalidUpto) return { valid: false, reason: 'replaced or withdrawn' };
      return { valid: true, rollNo: t.applicantId, name: c.data.name.split(' ').map((w: string) => w[0] + '***').join(' '), centre: c.data.centreName, shift: c.data.shift };
    }));
    a.get('/internal/audit', internal, h(async () => ({
      publications: await db().select().from(publications),
      rows: await rows(sql`SELECT revision, applicant_id AS "applicantId", data FROM result_rows ORDER BY revision, applicant_id`),
      cards: await db().select().from(cardView),
      sheetsSeen: await db().select().from(sheetsSeen),
    })));
    a.post('/internal/drop-cache', internal, h(async () => {
      const keys = await redis().keys('res:*');
      if (keys.length) await redis().del(...keys);
    }));
  },
}).then(() => every(200, announce));
void and;
