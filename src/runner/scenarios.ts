import { strict as assert } from 'node:assert';
import { admin, api, audit, control, controller, internal, kill, post, start, token, waitFor } from './client';
import * as p from '../seed/pipeline';
import { redis } from '../shared/redis';
import { cardToken } from '../shared/auth';
import { sleep } from '../shared/chaos';
import { rng } from '../domain/random';

export type Note = (msg: string) => void;
export interface Scenario { title: string; run: (seed: number, n: number, note: Note) => Promise<void> }

const slow = (what: string, ms: number) => (ms ? redis().set(`chaos:${what}:delayMs`, ms) : redis().del(`chaos:${what}:delayMs`));
const verifyCard = async (id: string, version: number) => (await api(`/api/results/verify/${cardToken(id, version)}`, {})).valid as boolean;

/** Paid, seated applicants. */
async function seated(seed: number, n: number) {
  const w = await p.setup(n, seed);
  await p.payFees(w);
  await p.allocate(w);
  return w;
}
/** Seated, with a provisional key and all sheets scored. */
async function sat(seed: number, n: number) {
  const w = await seated(seed, n);
  const sheets = await p.uploadAll(w);
  await p.provisionalKey(w);
  return { w, sheets };
}
/** Score, normalise, and return the run to publish. */
const complete = async () => { await p.scored(); return (await p.normalise()).normVersion; };
const allAnnounced = (revisions: number) => waitFor('announcement', async () => {
  const pubs = (await audit('results')).publications;
  return pubs.length === revisions && pubs.every((x: any) => x.announced);
});

export const scenarios: Record<number, Scenario> = {
  1: {
    title: 'gateway times out, callback twice, one an hour late',
    async run(seed, _n, note) {
      await control('sim-payment', { timeoutMs: 5000, callbackDelaysMs: [0, 3_600_000] });
      const w = await p.setup(3, seed);
      const id = w.ids[w.applicants.findIndex((a) => !a.waiver)];
      const me = token(id, 'applicant');
      const first = await waitFor<any>('payment to start', () => post('/api/payments/pay', me, { purpose: 'exam_fee' }));
      note(`gateway timed out; order ${first.orderId} stayed ${first.status}`);
      const again = await post('/api/payments/pay', me, { purpose: 'exam_fee' });
      assert(again.status === 'PAID' || again.orderId === first.orderId, 'a second order was created');
      const charges = async () => (await audit('payments')).ledger.filter((l: any) => l.applicantId === id && l.kind === 'charge');
      await waitFor('charge', async () => (await charges()).length === 1);
      await post('/admin/clock', admin, { advanceMs: 3_600_000 });
      await waitFor('late callback', async () => (await audit('payments')).callbacks.filter((c: any) => c.orderId === first.orderId).length >= 2);
      assert.equal((await charges()).length, 1);
      assert.equal((await audit('sim-payment')).orders.filter((o: any) => o.applicantId === id).length, 1);
      assert.equal((await post('/api/payments/pay', me, { purpose: 'exam_fee' })).status, 'PAID');
      note('two callbacks (one after 1 h of system time), exactly one charge');
    },
  },
  2: {
    title: 'allocation: no overfill, accessibility met, identical on rerun',
    async run(seed, n, note) {
      const w = await seated(seed, n);
      const first = await api('/api/allocation/status', controller);
      assert((await api('/api/allocation/verify', controller)).identical, 'dry run differs from stored seats');
      await internal('allocation', '/internal/clear', {});
      await p.allocate(w);
      const second = await api('/api/allocation/status', controller);
      assert.equal(second.hash, first.hash);
      const a = await audit('allocation');
      const special = new Set(a.applicants.filter((x: any) => x.needsGround || x.needsScribe).map((x: any) => x.applicantId));
      assert.equal(a.unallocated.filter((u: any) => special.has(u.applicant_id)).length, 0, 'an accessibility need was not met');
      for (const s of a.seats) {
        const x = a.applicants.find((y: any) => y.applicantId === s.applicantId);
        const cs = a.shifts.find((y: any) => y.centre_id === s.centreId && y.shift === s.shift);
        assert(x.prefs.includes(cs.district), 'seated outside preferences');
        if (x.needsGround) assert(s.seatNo <= cs.ground_capacity, `${s.applicantId} not on the ground floor`);
      }
      note(`${a.seats.length} seated, ${a.unallocated.length} unallocated, ${special.size} accessibility cases met, hash ${first.hash.slice(0, 16)} both times`);
    },
  },
  3: {
    title: 'a centre cancels; only its candidates move',
    async run(seed, n, note) {
      const w = await seated(seed, n);
      const before = (await audit('allocation')).seats;
      await p.release(before.length);
      const perCentre = new Map<string, string[]>();
      for (const s of before) (perCentre.get(s.centreId) ?? perCentre.set(s.centreId, []).get(s.centreId)!).push(s.applicantId);
      const [centre, moved] = [...perCentre].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
      await post(`/api/allocation/centres/${centre}/cancel`, controller);
      const after = await waitFor('reallocation', async () => {
        const a = await audit('allocation');
        return !a.seats.some((s: any) => s.centreId === centre) && a.seats.length + a.unallocated.length === w.n && a;
      });
      const now = new Map<string, any>(after.seats.map((s: any) => [s.applicantId, s]));
      for (const s of before) if (s.centreId !== centre) assert.deepEqual(now.get(s.applicantId), s, `${s.applicantId} moved without need`);
      const reseated = moved.filter((id) => now.has(id));
      await waitFor('new cards', async () => {
        const c = await audit('admitcards');
        return reseated.every((id) => c.versions.some((v: any) => v.applicantId === id && v.version === 2 && v.status === 'VALID'));
      });
      for (const id of moved) await waitFor(`old card of ${id} to be invalid`, async () => !(await verifyCard(id, 1)));
      const msgs = await waitFor('notifications', async () => {
        const m = (await audit('sim-sms')).messages.filter((x: any) => x.ref.includes('-card-'));
        const sent = (await audit('notifications')).notifications.filter((x: any) => x.kind === 'card' && x.channel === 'sms' && x.status !== 'QUEUED');
        return sent.length === reseated.length && m.length === reseated.length && m;
      });
      assert.equal(new Set(msgs.map((m: any) => m.ref)).size, msgs.length);
      note(`centre ${centre} with ${moved.length} candidates cancelled; ${reseated.length} reseated and told once, ${moved.length - reseated.length} listed unallocated, ${before.length - moved.length} untouched`);
    },
  },
  4: {
    title: 'card worker killed halfway; no gaps, no duplicates',
    async run(seed, n, note) {
      await seated(seed, n);
      const total = (await audit('allocation')).seats.length;
      await slow('cards', 150);
      await p.release(total, 0);
      await waitFor('some cards', async () => (await p.cardProgress()).done >= total * 0.3);
      await kill('worker-admitcards');
      const at = (await p.cardProgress()).done;
      assert(at < total, 'worker finished before it could be killed');
      note(`killed worker-admitcards at ${at}/${total}`);
      await sleep(3000);
      await start('worker-admitcards');
      await p.cardsDone(total);
      await slow('cards', 0);
      const c = await audit('admitcards');
      assert.equal(c.versions.length, total);
      assert.equal(new Set(c.versions.map((v: any) => v.applicantId)).size, total);
      assert(c.versions.every((v: any) => v.version === 1));
      note(`after restart ${c.versions.length}/${total}, exactly one card each`);
    },
  },
  5: {
    title: 'photo update regenerates one card, ahead of the bulk run',
    async run(seed, n, note) {
      await seated(seed, n);
      const total = (await audit('allocation')).seats.length;
      await slow('cards', 300);
      await p.release(total, 0);
      const first = (await waitFor('a first card', async () => {
        const c = await audit('admitcards');
        return c.versions.length && c;
      })).versions[0].applicantId as string;
      await api('/api/applications/applicants/me/photo', token(first, 'applicant'), {}, 'PUT');
      await waitFor('old card invalid', async () => !(await verifyCard(first, 1)));
      await waitFor('new card', async () => verifyCard(first, 2));
      const prog = await p.cardProgress();
      assert(prog.done < prog.total, 'bulk run had already finished, urgency not shown');
      note(`new card for ${first} issued while ${prog.total - prog.done} bulk cards were still waiting`);
      await slow('cards', 0);
      await p.cardsDone(total);
      const c = await audit('admitcards');
      assert.deepEqual(c.versions.filter((v: any) => v.version > 1).map((v: any) => v.applicantId), [first]);
    },
  },
  6: {
    title: 'many status checks while cards are generating',
    async run(seed, n, note) {
      await seated(seed, n);
      const ids: string[] = (await audit('allocation')).seats.map((s: any) => s.applicantId);
      await slow('cards', 100);
      await p.release(ids.length, 0);
      let ok = 0;
      const answers = new Set<string>();
      for (let round = 0; round < 5; round++)
        await Promise.all(ids.slice(0, 200).map(async (id) => { answers.add((await api('/api/results/cards/me', token(id, 'applicant'))).status); ok++; }));
      await slow('cards', 0);
      await p.cardsDone(ids.length);
      note(`${ok} status calls succeeded during generation; answers seen: ${[...answers].join(', ')}`);
    },
  },
  7: {
    title: 'upload breaks and resumes; a batch is uploaded twice',
    async run(seed, n, note) {
      const w = await seated(seed, n);
      const sheets = await p.sheetSpecs(w);
      const broken = await p.upload({ hubId: 'hub1', batchId: 'night-1', sheets, breakAfterChunks: 7 });
      assert(broken.broke);
      const resumed = await p.upload({ hubId: 'hub1', batchId: 'night-1', sheets });
      assert(!resumed.broke);
      note(`connection broke after ${broken.chunksSent} chunks; resume sent only the other ${resumed.chunksSent}`);
      const twice = await p.upload({ hubId: 'hub2', batchId: 'night-1-copy', sheets });
      const thrice = await p.upload({ hubId: 'hub2', batchId: 'night-1-copy', sheets });
      assert.equal(twice.duplicates, sheets.length);
      assert.equal(thrice.duplicates, sheets.length);
      await waitFor('all accepted', async () => (await audit('scoring')).sheets.length === sheets.length);
      const s = await audit('scanning');
      assert.equal(s.sheets.length, sheets.length);
      assert(s.sheets.every((x: any) => x.status === 'ACCEPTED'));
      await p.provisionalKey(w);
      assert.equal((await audit('scoring')).rawScores.length, sheets.length);
      note(`${sheets.length} sheets sent 3 times, stored and scored once each`);
    },
  },
  8: {
    title: 'unreadable sheets wait for a person; publication waits for them',
    async run(seed, n, note) {
      const w = await seated(seed, n);
      const sheets: any[] = await p.sheetSpecs(w);
      const bad = sheets.slice(0, Math.max(2, Math.floor(sheets.length * 0.05)));
      for (const s of bad) s.smudged = true;
      // The upload returns ids in the order sent, which tells the test whose sheet is whose.
      const { shas } = await p.upload({ batchId: 'batch-1', sheets });
      await waitFor('readable sheets', async () => (await audit('scoring')).sheets.length === sheets.length - bad.length);
      await p.provisionalKey(w);
      await p.finalKey(w);
      await p.scored();
      await assert.rejects(post('/api/scoring/normalise', controller), /409/);
      note(`${sheets.length - bad.length} readable sheets scored; normalisation refused while ${bad.length} await review`);
      const examiner = token('examiner', 'examiner');
      const queue = await api('/api/scanning/review', examiner);
      assert.equal(queue.length, bad.length);
      for (const item of queue)
        await post(`/api/scanning/review/${item.sheetId}`, examiner, { action: 'accept', applicantId: sheets[(shas as string[]).indexOf(item.sheetId)].applicantId });
      await waitFor('reviewed sheets', async () => (await audit('scoring')).sheets.length === sheets.length);
      await p.publish(await complete());
      note('after review every sheet was scored and the result published');
    },
  },
  9: {
    title: 'objections filed and paid; upheld ones refunded once',
    async run(seed, n, note) {
      const { w, sheets } = await sat(seed, n);
      await control('sim-payment', { refundTimeoutRate: 0.3 });
      // Questions 1-3 change in the final key (in shifts 1, 2, 3 respectively); 5 does not.
      const items = sheets.flatMap((s) => [1, 2, 3, 5].map((question) => ({ applicantId: s.applicantId, question }))).filter((_, i) => i % 2 === 0);
      const { filed } = await internal('scoring', '/internal/objections', { items });
      const pays = filed.map((id: string) => ({ applicantId: id.split('-')[0], purpose: `objection:${id}` }));
      await waitFor('all objections paid', async () => {
        await internal('payments', '/internal/pay-many', { items: pays }).catch(() => {});
        return (await audit('scoring')).objections.filter((o: any) => o.status === 'PAID').length === filed.length;
      }, 180_000);
      note(`${filed.length} objections filed and paid`);
      await p.finalKey(w);
      const upheld = (await audit('scoring')).objections.filter((o: any) => o.status === 'UPHELD').length;
      assert(upheld > 0 && upheld < filed.length);
      await waitFor('refunds', async () => (await audit('payments')).refunds.filter((r: any) => r.status === 'DONE').length === upheld, 180_000);
      const gw = await audit('sim-payment');
      assert.equal(gw.refunds.length, upheld);
      note(`${upheld} upheld and refunded once each; ${gw.refunds.filter((r: any) => r.requests > 1).length} refund calls were repeated after timeouts`);
    },
  },
  10: {
    title: 'revised key: 3 answers changed, 1 question dropped',
    async run(seed, n, note) {
      const { w, sheets } = await sat(seed, n);
      await p.finalKey(w);
      await p.publish(await complete());
      const s = await audit('scoring');
      assert.equal(s.rawScores.filter((r: any) => r.keyVersion === 2).length, sheets.length);
      const rows = (await audit('results')).rows;
      assert.equal(rows.length, sheets.length);
      const mine = rows.find((r: any) => r.data.changes.length > 1) ?? rows[0];
      const seen = await api('/api/results/me', token(mine.applicantId, 'applicant'));
      assert.equal(seen.raw - seen.provisionalRaw, seen.changes.reduce((t: number, c: any) => t + c.to - c.from, 0));
      note(`all ${sheets.length} sheets rescored; ${mine.applicantId} sees raw ${seen.provisionalRaw} -> ${seen.raw} because of questions ${seen.changes.map((c: any) => c.question).join(', ')}`);
    },
  },
  11: {
    title: 'scoring worker killed halfway through re-scoring',
    async run(seed, n, note) {
      const { w, sheets } = await sat(seed, n);
      await slow('score', 1500);
      await p.finalKey(w);
      const done = async () => (await audit('scoring')).rawScores.filter((r: any) => r.keyVersion === 2).length;
      await waitFor('some rescoring', async () => (await done()) >= sheets.length * 0.2);
      await kill('worker-scoring');
      const at = await done();
      assert(at < sheets.length, 'worker finished before it could be killed');
      note(`killed worker-scoring at ${at}/${sheets.length}`);
      await assert.rejects(post('/api/scoring/normalise', controller), /409/);
      await sleep(3000);
      await start('worker-scoring');
      await slow('score', 0);
      await p.publish(await complete());
      assert.equal(await done(), sheets.length);
      note('rescoring finished after restart; each sheet has one score per key version');
    },
  },
  12: {
    title: 'live at the announced minute; lookups with scoring stopped',
    async run(seed, n, note) {
      const { w } = await sat(seed, n);
      await p.finalKey(w);
      const run = await complete();
      const nowMs = Date.parse((await post('/admin/clock', admin, {})).now);
      const at = new Date(nowMs + 3_600_000).toISOString();
      await p.publish(run, '', at);
      const ids: string[] = (await audit('results')).rows.map((r: any) => r.applicantId);
      const statuses = () => Promise.all(ids.map((id) => api('/api/results/me', token(id, 'applicant')).then(() => 200, (e) => e.status)));
      assert((await statuses()).every((s) => s === 404), 'something was visible early');
      note(`published for ${at}; all ${ids.length} lookups refused before it`);
      await kill('scoring');
      await kill('worker-scoring');
      try {
        await post('/admin/clock', admin, { set: at });
        assert((await statuses()).every((s) => s === 200), 'a lookup failed at the minute');
        await internal('results', '/internal/drop-cache', {});
        assert((await statuses()).every((s) => s === 200), 'lookups need the cache');
        note('all visible at the minute with scoring stopped, also with the Redis cache dropped');
      } finally {
        await start('scoring');
        await start('worker-scoring');
      }
    },
  },
  13: {
    title: 'SMS limited to 100/s and silently dropping; fallback without duplicates',
    async run(seed, n, note) {
      await control('sim-sms', { dropRate: 0.05 });
      const { w, sheets } = await sat(seed, n);
      await p.finalKey(w);
      await p.publish(await complete());
      const sms = async () => (await audit('sim-sms')).messages;
      await waitFor('all SMS', async () => (await sms()).length >= sheets.length);
      const sent = await sms();
      const times: number[] = sent.map((m: any) => m.real).sort((a: number, b: number) => a - b);
      let peak = 0;
      for (let i = 0, j = 0; i < times.length; i++) { while (times[i] - times[j] >= 1000) j++; peak = Math.max(peak, i - j + 1); }
      assert(peak <= 100);
      const dropped = sent.filter((m: any) => !m.delivered).length;
      assert(dropped > 0, 'nothing was dropped');
      await post('/admin/clock', admin, { advanceMs: 61_000 });
      await waitFor('fallback', async () => (await audit('sim-whatsapp')).messages.length >= dropped);
      await waitFor('receipts', async () => (await audit('notifications')).notifications.filter((x: any) => x.status === 'DELIVERED').length >= sheets.length);
      assert.equal((await audit('sim-whatsapp')).messages.length, dropped);
      note(`${sent.length} SMS, peak ${peak} in any second, ${dropped} silently dropped, all ${dropped} reached by WhatsApp, no repeats`);
    },
  },
  14: {
    title: 'correction after publication; departments down (partial)',
    async run(seed, n, note) {
      const { w } = await sat(seed, n);
      await p.finalKey(w);
      await p.publish(await complete());
      await allAnnounced(1);
      await waitFor('first notifications', async () => (await audit('sim-department')).received.length >= 1);
      await control('sim-department', { down: ['D01', 'D02'] });
      await p.finalKey(w, [6, 7, 8, 9, 10].map((question) => ({ shift: 1, question, dropped: true })));
      await p.publish(await complete(), 'Shift 1 questions 6-10 dropped after publication');
      await allAnnounced(2);
      await waitFor('department messages', async () => (await audit('notifications')).departments.some((d: any) => d.revision === 2));
      await sleep(3000);
      const pending = (await audit('notifications')).departments.filter((d: any) => !d.deliveredAt).length;
      await control('sim-department', { down: [] });
      await waitFor('delivery after recovery', async () => (await audit('notifications')).departments.every((d: any) => d.deliveredAt), 150_000);
      const feed = await api('/api/notifications/feed?cursor=0', token('D01', 'department'));
      note(`revision 2 published with a reason; ${pending} deliveries pending while departments were down, all delivered after; D01 feed has ${feed.items.length} item(s)`);
    },
  },
  16: {
    title: 'a corrupt image blocks nothing and someone is told',
    async run(seed, n, note) {
      const w = await seated(seed, n);
      const sheets: any[] = await p.sheetSpecs(w);
      sheets[rng(seed).int(Math.min(5, sheets.length))].corrupt = true;
      await p.upload({ batchId: 'batch-1', sheets });
      await waitFor('other sheets', async () => (await audit('scoring')).sheets.length === sheets.length - 1);
      const alerts = await waitFor('alert', async () => {
        const a = await api('/api/notifications/alerts', token('hub1', 'hub'));
        return a.length === 1 && a;
      });
      assert.equal((await audit('scanning')).sheets.filter((s: any) => s.status === 'REJECTED').length, 1);
      note(`${sheets.length - 1} good sheets processed; corrupt one rejected (${alerts[0].detail.reason}) and alerted`);
    },
  },
};
