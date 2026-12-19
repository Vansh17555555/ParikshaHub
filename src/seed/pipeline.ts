import { api, audit, control, controller, internal, post, waitFor } from '../runner/client';
import { redis } from '../shared/redis';
import { queue, QUEUES } from '../shared/queue';
import { resetClock } from '../shared/clock';
import { stream } from '../shared/bus';
import { sleep } from '../shared/chaos';
import { departmentIds, makeAnswers, makeApplicants, makeCentres, makeKey } from './data';

export const SERVICES = ['applications', 'payments', 'allocation', 'admitcards', 'scanning', 'scoring', 'results', 'notifications', 'gateway'];
export const SIMS = ['sim-payment', 'sim-sms', 'sim-whatsapp', 'sim-department', 'sim-hub'];

export interface World { seed: number; n: number; ids: string[]; applicants: ReturnType<typeof makeApplicants>; key: ReturnType<typeof makeKey> }

/** Empties every store so that a run with the same seed behaves the same. Demo and test use only. */
export async function reset() {
  for (const s of SIMS) await internal(s, '/reset', {});
  const clear = async () => {
    for (const q of QUEUES) await queue(q).obliterate({ force: true });
    for (const s of SERVICES) await redis().xtrim(stream(s), 'MAXLEN', 0);
    await redis().del('ev:dead');
    const keys = [...await redis().keys('chaos:*'), ...await redis().keys('res:*')];
    if (keys.length) await redis().del(...keys);
  };
  await resetClock();
  await clear();
  await sleep(1000); // let in-flight work finish before the tables are emptied
  for (const s of SERVICES) await internal(s, '/internal/reset', {});
  await clear();
  await internal('gateway', '/internal/seed-staff', {});
}

export async function setup(n: number, seed: number): Promise<World> {
  const applicants = makeApplicants(n, seed);
  await internal('allocation', '/internal/centres', { centres: makeCentres(n) });
  await internal('notifications', '/internal/departments', {
    departments: departmentIds.map((id) => ({ id, secret: `secret-${id}`, endpoint: `http://sim-department:3000/hook/${id}` })),
  });
  const vacancies = Math.max(1, Math.ceil((n * 3200) / 900_000));
  await internal('results', '/internal/posts', { posts: departmentIds.map((deptId) => ({ deptId, vacancies })) });
  const { ids } = await internal<{ ids: string[] }>('applications', '/internal/applicants', { applicants });
  return { seed, n, ids, applicants, key: makeKey(seed) };
}

export async function payFees(w: World) {
  await waitFor('fee dues', async () => (await audit('payments')).ledger.length >= w.applicants.filter((a) => a.waiver).length);
  const items = w.ids.filter((_, i) => !w.applicants[i].waiver).map((applicantId) => ({ applicantId, purpose: 'exam_fee' }));
  await waitFor('all fees paid', async () => {
    const paid = new Set((await audit('payments')).ledger.map((l: any) => l.applicantId));
    const missing = items.filter((i) => !paid.has(i.applicantId));
    if (missing.length) await internal('payments', '/internal/pay-many', { items: missing });
    return paid.size >= w.n;
  }, 180_000);
  await waitFor('allocation to know who paid', async () => (await audit('allocation')).applicants.filter((a: any) => a.paid && a.prefs).length >= w.n);
}

export async function allocate(w: World) {
  await post('/api/allocation/run', controller);
  return waitFor('allocation', async () => {
    const a = await audit('allocation');
    return a.seats.length + a.unallocated.length === w.n && a;
  }, 180_000);
}

export const cardProgress = () => api('/api/admitcards/progress', controller);

export async function release(expected: number, timeoutMs = 300_000) {
  await waitFor('admit card service to know all seats', async () => (await audit('admitcards')).inputs.filter((i: any) => i.seat && i.photoKey && i.name).length >= expected);
  await post('/api/admitcards/release', controller);
  if (timeoutMs) await cardsDone(expected, timeoutMs);
}
export const cardsDone = (expected: number, timeoutMs = 300_000) => waitFor('all admit cards', async () => {
  const p = await cardProgress();
  return p.total >= expected && p.done === p.total;
}, timeoutMs);

export async function sheetSpecs(w: World, ids?: string[]) {
  const seats = (await audit('allocation')).seats as { applicantId: string; shift: number }[];
  return seats.filter((s) => !ids || ids.includes(s.applicantId)).sort((a, b) => a.applicantId.localeCompare(b.applicantId))
    .map((s) => ({ applicantId: s.applicantId, answers: makeAnswers(w.seed, Number(s.applicantId.slice(3)), w.key[s.shift]) }));
}
export const upload = (body: object) => internal('sim-hub', '/upload', body);

export async function uploadAll(w: World) {
  const sheets = await sheetSpecs(w);
  await upload({ batchId: 'batch-1', sheets });
  await waitFor('sheets to reach scoring', async () => (await audit('scoring')).sheets.length >= sheets.length, 180_000);
  return sheets;
}

export const scoringStatus = () => api('/api/scoring/status', controller);
export const scored = (timeoutMs = 180_000) => waitFor('scoring', async () => (await scoringStatus()).unscored === 0, timeoutMs);

export async function provisionalKey(w: World) {
  await post('/api/scoring/keys', controller, { kind: 'provisional', keys: w.key });
  await scored();
}

/** 3 changed answers and 1 dropped question (scenario 10). */
export const revisedChanges = (w: World) => [
  { shift: 1, question: 1, accept: [(w.key[1][0].accept[0] + 1) % 4] },
  { shift: 2, question: 2, accept: [w.key[2][1].accept[0], (w.key[2][1].accept[0] + 1) % 4] },
  { shift: 3, question: 3, accept: [(w.key[3][2].accept[0] + 2) % 4] },
  { shift: 1, question: 4, dropped: true },
];
export async function finalKey(w: World, changes: object[] = revisedChanges(w)) {
  await post('/api/scoring/keys', controller, { kind: 'final', changes });
}

export const normalise = () => waitFor<{ normVersion: number }>('normalisation', () => post('/api/scoring/normalise', controller), 180_000);
export const publish = (normVersion: number, reason = '', publishAt?: string) =>
  waitFor('publication', () => post<{ revision: number; publishAt: number; count: number }>('/api/results/publications', controller, { normVersion, reason, publishAt }), 120_000);

/** Everything from application to published result, reporting how long each stage took. */
export async function fullRun(n: number, seed: number) {
  const timed = async <T>(stage: string, fn: () => Promise<T>) => {
    const t = Date.now();
    const out = await fn();
    console.log(`stage ${stage.padEnd(28)} ${((Date.now() - t) / 1000).toFixed(1).padStart(7)} s`);
    return out;
  };
  const w = await timed('register', () => setup(n, seed));
  await timed('pay fees', () => payFees(w));
  const seats = (await timed('allocate', () => allocate(w))).seats.length;
  await timed(`generate ${seats} admit cards`, () => release(seats, 1_800_000));
  await timed('upload and ingest sheets', () => uploadAll(w));
  await timed('score (provisional key)', () => provisionalKey(w));
  await timed('re-score (final key)', async () => { await finalKey(w); await scored(1_800_000); });
  const run = await timed('normalise', () => normalise());
  await timed('publish', () => publish(run.normVersion));
  return w;
}
export { control };
