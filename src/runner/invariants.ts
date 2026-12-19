import { api, audit, gatewayUrl, token } from './client';
import { cardToken } from '../shared/auth';

export interface Check { id: number; name: string; status: 'PASS' | 'FAIL' | 'n/a'; detail: string }

const count = <T>(xs: T[], key: (x: T) => string) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return m;
};
const repeated = (m: Map<string, number>) => [...m].filter(([, n]) => n > 1).map(([k]) => k);

/** Checks all ten invariants from what the services and simulators report. */
export async function checkInvariants(): Promise<Check[]> {
  const [pay, gw, alloc, cards, scan, score, results, notes, sms, wa, hub] = await Promise.all(
    ['payments', 'sim-payment', 'allocation', 'admitcards', 'scanning', 'scoring', 'results', 'notifications', 'sim-sms', 'sim-whatsapp', 'sim-hub'].map(audit));
  const out: Check[] = [];
  const add = (id: number, name: string, applicable: boolean, problems: string[], ok: string) => out.push({
    id, name, status: !applicable ? 'n/a' : problems.length ? 'FAIL' : 'PASS',
    detail: !applicable ? 'nothing to check in this run' : problems.length ? `${problems.length} problem(s): ${problems.slice(0, 3).join('; ')}` : ok,
  });

  // 1. money: our ledger and the gateway's own books
  {
    const refundedAtGateway = new Set(gw.refunds.map((r: any) => r.orderId));
    const taken = gw.orders.filter((o: any) => o.status === 'SUCCESS' && !refundedAtGateway.has(o.orderId) && o.purpose === 'exam_fee');
    const problems = [
      ...repeated(count<any>(taken, (o) => o.applicantId)).map((a) => `${a} charged twice at the gateway`),
      ...repeated(count<any>(pay.ledger.filter((l: any) => l.kind === 'charge'), (l) => `${l.applicantId} ${l.purpose}`)).map((k) => `double ledger charge ${k}`),
      ...repeated(count<any>(gw.refunds, (r) => r.orderId)).map((o) => `order ${o} refunded twice`),
    ];
    const upheld = score.objections.filter((o: any) => o.status === 'UPHELD');
    const refunds = count<any>(pay.ledger.filter((l: any) => l.kind === 'refund'), (l) => l.purpose);
    for (const o of upheld) if (refunds.get(`objection:${o.id}`) !== 1) problems.push(`upheld ${o.id} has ${refunds.get(`objection:${o.id}`) ?? 0} refunds`);
    add(1, 'fee charged once, upheld objection refunded once', pay.ledger.length > 0, problems, `${taken.length} fees taken once, ${upheld.length} upheld objections refunded once`);
  }
  // 2. capacity
  add(2, 'no centre-shift over capacity', alloc.shifts.length > 0,
    alloc.shifts.filter((s: any) => s.actual > s.capacity || s.actual !== s.allocated || s.scribe_allocated > s.scribe_capacity || (s.cancelled && s.actual))
      .map((s: any) => `${s.centre_id}/${s.shift}: ${s.actual}/${s.capacity}`), `${alloc.shifts.length} centre-shifts within capacity`);
  // 3. exactly one seat (determinism is checked by scenario 2 and the property tests)
  {
    const seated = new Set(alloc.seats.map((s: any) => s.applicantId));
    const listed = new Set(alloc.unallocated.map((u: any) => u.applicant_id));
    const problems = [
      ...repeated(count<any>(alloc.seats, (s) => s.applicantId)).map((a) => `${a} has two seats`),
      ...repeated(count<any>(alloc.seats, (s) => `${s.centreId}/${s.shift}/${s.seatNo}`)).map((s) => `seat ${s} used twice`),
      ...(seated.size ? alloc.applicants.filter((a: any) => a.paid && !seated.has(a.applicantId) && !listed.has(a.applicantId)).map((a: any) => `${a.applicantId} paid, no seat and not listed`) : []),
    ];
    add(3, 'one seat per candidate (or listed as unallocated)', seated.size > 0, problems, `${seated.size} seated, ${listed.size} listed as unallocated`);
  }
  // 4. sheets
  {
    const stored = new Map<string, any>(scan.sheets.map((s: any) => [s.sheetId, s]));
    const inScoring = new Set(score.sheets.map((s: any) => s.sheetId));
    const problems = [
      ...(hub.sent as string[]).filter((sha) => !stored.has(sha)).map((s) => `uploaded sheet ${s.slice(0, 8)} is missing`),
      ...scan.sheets.filter((s: any) => s.status === 'RECEIVED').map((s: any) => `sheet ${s.sheetId.slice(0, 8)} stuck`),
      ...scan.sheets.filter((s: any) => s.status === 'ACCEPTED' && !inScoring.has(s.sheetId)).map((s: any) => `accepted sheet ${s.sheetId.slice(0, 8)} never reached scoring`),
      ...repeated(count<any>(score.sheets, (s) => s.applicantId)).map((a) => `${a} has two sheets`),
      ...repeated(count<any>(score.rawScores, (r) => `${r.sheetId} v${r.keyVersion}`)).map((k) => `scored twice ${k}`),
    ];
    add(4, 'no sheet lost or scored twice', stored.size > 0, problems, `${stored.size} sheets, ${score.rawScores.length} scores, one per sheet and key`);
  }
  // 5. traceability
  {
    const images = new Set(scan.sheets.map((s: any) => s.sheetId));
    const keys = new Set(score.keys.map((k: any) => k.version));
    const problems = results.rows.filter((r: any) => !images.has(r.data.sheetId) || !keys.has(r.data.keyVersion) || !r.data.normVersion || !r.data.imageKey)
      .map((r: any) => `${r.applicantId} rev ${r.revision} cannot be traced`);
    add(5, 'every mark traces to image, key and normalisation version', results.rows.length > 0, problems, `${results.rows.length} result rows traced`);
  }
  // 6. publication
  {
    const t = Number((await api('/public/time', {})).now);
    const finalKeys = new Set(score.keys.filter((k: any) => k.kind === 'final').map((k: any) => k.version));
    const problems: string[] = results.rows.filter((r: any) => !finalKeys.has(r.data.keyVersion)).map((r: any) => `${r.applicantId} published from a non-final key`);
    const first = results.publications.find((p: any) => p.revision === 1);
    if (first && first.publishAt > t && results.rows[0]) {
      const res = await fetch(`${gatewayUrl}/api/results/me`, { headers: token(results.rows[0].applicantId, 'applicant') });
      if (res.status !== 404) problems.push(`result visible before its minute (HTTP ${res.status})`);
    }
    if (first) {
      const published = new Set(results.rows.filter((r: any) => r.revision === 1).map((r: any) => r.data.sheetId));
      problems.push(...scan.sheets.filter((s: any) => s.status === 'ACCEPTED' && !published.has(s.sheetId)).map((s: any) => `sheet ${s.sheetId.slice(0, 8)} not in the published result`));
    }
    add(6, 'published only when complete, seen only from the minute', results.publications.length > 0, problems, 'every row is from a final key and every accepted sheet is included');
  }
  // 7. revisions
  {
    const problems = [...results.publications].sort((a: any, b: any) => a.revision - b.revision)
      .flatMap((p: any, i: number) => (p.revision !== i + 1 || !p.reason ? [`revision ${p.revision} is unnumbered or has no reason`] : []));
    add(7, 'corrections are numbered revisions with a reason', results.publications.length > 0, problems, `${results.publications.length} revision(s), each with a reason`);
  }
  // 8. replaced cards are invalid, also through the QR check
  {
    const wanted = new Map<string, number>(cards.cards.map((c: any) => [c.applicantId, c.wanted]));
    const stale = cards.versions.filter((v: any) => v.status === 'INVALID').slice(0, 50);
    const fresh = cards.versions.filter((v: any) => v.status === 'VALID').slice(0, 20);
    const check = async (v: any) => (await api(`/api/results/verify/${cardToken(v.applicantId, v.version)}`, {})).valid as boolean;
    const problems: string[] = [];
    for (const v of stale) if (await check(v)) problems.push(`old card ${v.applicantId} v${v.version} still verifies`);
    for (const v of fresh) if (!(await check(v))) problems.push(`current card ${v.applicantId} v${v.version} does not verify`);
    for (const v of cards.versions) if (v.status === 'VALID' && v.version !== wanted.get(v.applicantId)) problems.push(`out-of-date valid card for ${v.applicantId}`);
    add(8, 'replaced cards show as invalid, including by QR', cards.versions.length > 0, problems, `${stale.length} old and ${fresh.length} current QR codes checked`);
  }
  // 9. notifications
  {
    const sent: [string, any][] = [...sms.messages.map((m: any) => ['sms', m]), ...wa.messages.map((m: any) => ['whatsapp', m]), ...wa.email.map((m: any) => ['email', m])] as any;
    const problems = repeated(count(sent, ([c, m]) => `${c} ${m.ref}`)).map((k) => `sent twice: ${k}`);
    // "Everyone reached" is only final once no notification is still waiting for a receipt or a fallback.
    const open = notes.notifications.filter((n: any) => ['QUEUED', 'SENDING', 'SENT'].includes(n.status)).length;
    const lost = new Map<string, boolean>();
    for (const n of notes.notifications) {
      const k = `${n.applicantId} ${n.kind} ${n.ref}`;
      lost.set(k, (lost.get(k) ?? true) && n.status === 'UNREACHED');
    }
    for (const [k, v] of lost) if (v) problems.push(`${k} not reached on any channel`);
    add(9, 'everyone notified, never twice on one channel', sent.length > 0, problems, `${sent.length} sends, no repeats on a channel${open ? `, ${open} awaiting a receipt` : ', all delivered'}`);
  }
  // 10. privacy
  {
    const ids: string[] = alloc.applicants.map((a: any) => a.applicantId).sort().slice(0, 2);
    const problems: string[] = [];
    if (ids.length === 2) {
      const me = token(ids[0], 'applicant');
      const status = async (path: string, headers: Record<string, string> = {}) => (await fetch(`${gatewayUrl}${path}`, { headers })).status;
      for (const path of ['/api/applications/applicants/me', '/api/results/me', '/api/results/me/sheet', '/api/results/cards/me/pdf', '/api/payments/me'])
        if ((await status(path)) !== 401) problems.push(`${path} readable without login`);
      for (const path of ['/api/scanning/review', '/api/allocation/status', '/api/results/publications', '/api/results/department', '/api/notifications/feed', '/admin/queues'])
        if ((await status(path, me)) !== 403) problems.push(`applicant can read ${path}`);
      for (const path of ['/api/applications/internal/applicants', '/api/results/internal/audit', '/api/results/%69nternal/audit', '/api/results/Internal/audit', '/api/results//internal/audit'])
        if ((await status(path, me)) < 400) problems.push(`internal path reachable: ${path}`);
      const mine = await (await fetch(`${gatewayUrl}/api/applications/applicants/me?id=${ids[1]}`, { headers: me })).json() as any;
      if (mine.id !== ids[0]) problems.push('could read another candidate by parameter');
      const forged = token(ids[1], 'applicant').authorization.slice(0, -2) + 'xx';
      if ((await status('/api/applications/applicants/me', { authorization: forged })) !== 401) problems.push('forged token accepted');
    }
    add(10, "nobody sees another candidate's data", ids.length === 2, problems, 'anonymous, cross-role, internal-path and forged-token attempts all refused');
  }
  return out;
}
