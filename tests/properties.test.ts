// Invariants 2, 3 and 4 under random action sequences.
import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { allocate, canonical, Candidate, CentreShift, Seat } from '../src/domain/allocate';
import { drawSheet, applicantId } from '../src/domain/sheet';
import { internal, audit, waitFor } from '../src/runner/client';
import { reset } from '../src/seed/pipeline';
import { sign } from '../src/shared/auth';

const districts = ['X', 'Y', 'Z', 'W'];
const person = fc.record({
  appliedAt: fc.integer({ min: 0, max: 20 }),
  prefs: fc.shuffledSubarray(districts, { minLength: 3, maxLength: 3 }),
  needsGround: fc.boolean(), needsScribe: fc.boolean(),
});
const centre = fc.record({ district: fc.constantFrom(...districts), capacity: fc.integer({ min: 0, max: 6 }), ground: fc.integer({ min: 0, max: 6 }), scribe: fc.integer({ min: 0, max: 3 }) });
type Action = { kind: 'register'; people: any[] } | { kind: 'allocate' } | { kind: 'cancel'; which: number };
const action: fc.Arbitrary<Action> = fc.oneof(
  fc.array(person, { maxLength: 8 }).map((people) => ({ kind: 'register' as const, people })),
  fc.constant({ kind: 'allocate' as const }),
  fc.nat(20).map((which) => ({ kind: 'cancel' as const, which })),
);

describe('invariants 2 and 3: allocation under random registrations, runs and cancellations', () => {
  it('never overfills, never double-seats, only moves the affected, and repeats exactly', () => {
    fc.assert(fc.property(fc.array(centre, { minLength: 1, maxLength: 8 }), fc.array(action, { maxLength: 25 }), (spec, actions) => {
      const centres: CentreShift[] = spec.map((c, i) => ({ centreId: `c${i}`, district: c.district, shift: 1 + (i % 3), capacity: c.capacity, groundCapacity: Math.min(c.ground, c.capacity), scribeCapacity: c.scribe }));
      const people: Candidate[] = [];
      const cancelled = new Set<string>();
      let seats: Seat[] = [];
      for (const a of actions) {
        if (a.kind === 'register') a.people.forEach((p) => people.push({ ...p, id: `p${people.length}` }));
        if (a.kind === 'cancel') cancelled.add(centres[a.which % centres.length].centreId);
        if (a.kind === 'register') continue;
        // What the service does: free cancelled seats, then seat whoever has none.
        const kept = seats.filter((s) => !cancelled.has(s.centreId));
        const open = centres.filter((c) => !cancelled.has(c.centreId)).map((c) => {
          const here = kept.filter((s) => s.centreId === c.centreId && s.shift === c.shift);
          return { ...c, takenSeats: here.map((s) => s.seatNo), scribeTaken: here.filter((s) => s.scribe).length };
        });
        const waiting = people.filter((p) => !kept.some((s) => s.applicantId === p.id));
        const first = allocate(waiting, open);
        expect(canonical(allocate([...waiting].reverse(), [...open].reverse()).assigned)).toBe(canonical(first.assigned));
        const next = [...kept, ...first.assigned];

        for (const s of seats) if (!cancelled.has(s.centreId)) expect(next).toContainEqual(s);
        expect(new Set(next.map((s) => s.applicantId)).size).toBe(next.length);
        expect(new Set(next.map((s) => `${s.centreId}/${s.shift}/${s.seatNo}`)).size).toBe(next.length);
        for (const c of centres) {
          const here = next.filter((s) => s.centreId === c.centreId);
          expect(here.length).toBeLessThanOrEqual(cancelled.has(c.centreId) ? 0 : c.capacity);
          expect(here.filter((s) => s.scribe).length).toBeLessThanOrEqual(c.scribeCapacity);
          expect(here.every((s) => s.seatNo >= 1 && s.seatNo <= c.capacity)).toBe(true);
        }
        for (const s of next) if (people.find((p) => p.id === s.applicantId)!.needsGround) expect(s.ground).toBe(true);
        expect(next.length + first.unallocated.length).toBe(people.length);
        seats = next;
      }
    }), { numRuns: 500, seed: 42 });
  });
});

// Needs the running stack (docker compose run --rm tools test).
describe('invariant 4: random uploads, breaks, repeats and two hubs against the running scanning service', () => {
  const url = 'http://scanning:3000';
  const sheets = Array.from({ length: 4 }, (_, i) => {
    const body = drawSheet(applicantId(i + 1), Array.from({ length: 150 }, (_, q) => [(q + i) % 4]));
    return { body, sha: createHash('sha256').update(body).digest('hex') };
  });
  const step = fc.record({ sheet: fc.nat(3), hub: fc.constantFrom('hub1', 'hub2'), op: fc.constantFrom('announce', 'chunk', 'complete', 'all'), chunk: fc.nat(8) });

  beforeAll(reset, 60_000);

  it('stores each sheet at most once and never loses a completed one', async () => {
    const completed = new Set<string>();
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 15 }), async (steps) => {
      for (const s of steps) {
        const { body, sha } = sheets[s.sheet];
        const headers = { authorization: `Bearer ${sign(s.hub, 'hub')}` };
        const size = 256, n = Math.ceil(body.length / size);
        const announce = () => fetch(`${url}/uploads`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ sha256: sha, size: body.length, chunkSize: size, batchId: 'p' }) });
        const chunk = (i: number) => fetch(`${url}/uploads/${sha}/chunks/${i}`, { method: 'PUT', headers, body: new Uint8Array(body.subarray(i * size, (i + 1) * size)) });
        const complete = async () => { if ((await fetch(`${url}/uploads/${sha}/complete`, { method: 'POST', headers })).ok) completed.add(sha); };
        if (s.op === 'announce') await announce();
        if (s.op === 'chunk') await chunk(s.chunk % n);
        if (s.op === 'complete') await complete();
        if (s.op === 'all') { await announce(); for (let i = 0; i < n; i++) await chunk(i); await complete(); }
      }
      const stored: string[] = (await audit('scanning')).sheets.map((x: any) => x.sheetId);
      expect(new Set(stored).size).toBe(stored.length);
      for (const sha of completed) expect(stored).toContain(sha);
    }), { numRuns: 25, seed: 42 });

    await waitFor('ingest', async () => (await audit('scoring')).sheets.length === completed.size);
    expect((await audit('scoring')).sheets.length).toBe(completed.size);
    await internal('scanning', '/health');
  }, 120_000);
});
