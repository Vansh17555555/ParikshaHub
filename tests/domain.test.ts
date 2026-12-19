import { describe, expect, it } from 'vitest';
import { allocate, canonical, Candidate, CentreShift } from '../src/domain/allocate';
import { normalise, rank, round2, score } from '../src/domain/scoring';
import { applicantId, drawSheet, readSheet } from '../src/domain/sheet';
import { UPCASTERS, upcast } from '../src/shared/events';
import { cardToken, readCardToken, sign, verify } from '../src/shared/auth';

const key = [{ accept: [0] }, { accept: [1, 2] }, { accept: [], dropped: true }, { accept: [3] }];

describe('scoring (brief: +1, -0.25, 0, dropped, multiple correct)', () => {
  it('applies every rule', () => {
    expect(score([[0], [2], [], []], key).raw).toBe(3); // right, either right, dropped, blank
    expect(score([[1], [0], [0], [0]], key).raw).toBe(1 - 0.75);
    expect(score([[0, 1], [], [], []], key).wrong).toBe(1); // two bubbles
  });
  it('rounds half away from zero to 2 decimals', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(-0.001)).toBe(0);
  });
  it('normalises with the brief formula', () => {
    const out = normalise([{ shift: 1, raw: 10 }, { shift: 1, raw: 20 }, { shift: 2, raw: 50 }, { shift: 2, raw: 70 }]);
    // overall mean 37.5, population SD 23.8485; each shift's two values are -1 and +1 SD
    expect(out.map((r) => r.normalised)).toEqual([13.65, 61.35, 13.65, 61.35]);
  });
  it('handles a shift where everyone scored the same', () => {
    expect(normalise([{ shift: 1, raw: 5 }, { shift: 2, raw: 1 }, { shift: 2, raw: 3 }])[0].normalised).toBe(3);
  });
  it('breaks ties by fewer wrong, then earlier birth, then roll number', () => {
    const r = (applicantId: string, wrong: number, dob: string) => ({ applicantId, wrong, dob, normalised: 50 });
    expect(rank([r('d', 2, '1990-01-01'), r('c', 1, '1995-01-01'), r('b', 1, '1991-01-01'), r('a', 1, '1995-01-01')]).map((x) => x.applicantId))
      .toEqual(['b', 'a', 'c', 'd']);
  });
});

describe('allocation', () => {
  const centre = (centreId: string, district: string, capacity: number, ground = 1): CentreShift =>
    ({ centreId, district, shift: 1, capacity, groundCapacity: ground, scribeCapacity: 1 });
  const person = (id: string, appliedAt: number, extra: Partial<Candidate> = {}): Candidate =>
    ({ id, appliedAt, prefs: ['X', 'Y', 'Z'], needsGround: false, needsScribe: false, ...extra });

  it('seats accessibility needs first, then by preference and application time', () => {
    const { assigned, unallocated } = allocate(
      [person('early', 1), person('late', 2), person('wheelchair', 9, { needsGround: true })],
      [centre('c1', 'X', 2)]);
    expect(assigned.find((s) => s.applicantId === 'wheelchair')!.seatNo).toBe(1);
    expect(assigned.map((s) => s.applicantId).sort()).toEqual(['early', 'wheelchair']);
    expect(unallocated.map((u) => u.applicantId)).toEqual(['late']);
  });
  it('gives the same result whatever order the input arrives in', () => {
    const people = [person('a', 3), person('b', 1), person('c', 2)];
    const centres = [centre('c2', 'Y', 5), centre('c1', 'X', 2)];
    expect(canonical(allocate([...people].reverse(), [...centres].reverse()).assigned)).toBe(canonical(allocate(people, centres).assigned));
  });
});

describe('answer sheets', () => {
  const answers = Array.from({ length: 150 }, (_, i) => (i % 5 === 4 ? [] : [i % 4]));
  it('reads back what was drawn', () => {
    expect(readSheet(drawSheet(applicantId(1234567), answers))).toEqual({ readable: true, applicantId: 'APP1234567', answers });
  });
  it('sends a smudged roll number to a person', () => {
    expect(readSheet(drawSheet(applicantId(7), answers, { smudged: true })).readable).toBe(false);
  });
  it('rejects a damaged image', () => {
    const png = drawSheet(applicantId(7), answers);
    expect(() => readSheet(png.subarray(0, png.length - 20))).toThrow();
    expect(() => readSheet(Buffer.from('not an image'))).toThrow();
  });
});

describe('events and tokens', () => {
  it('upgrades an older event shape before a consumer sees it', () => {
    UPCASTERS.Example = { 1: (p) => ({ fullName: p.name }) };
    const old = { id: '1', type: 'Example', schemaVersion: 1, occurredAt: '', producer: '', correlationId: '', payload: { name: 'x' } };
    expect(upcast(old)).toMatchObject({ schemaVersion: 2, payload: { fullName: 'x' } });
    delete UPCASTERS.Example;
  });
  it('rejects forged session and card tokens', () => {
    expect(verify(sign('APP0000001', 'applicant'))!.sub).toBe('APP0000001');
    expect(verify(sign('APP0000001', 'applicant') + 'x')).toBeNull();
    const t = cardToken('APP0000001', 2);
    expect(readCardToken(t)).toEqual({ applicantId: 'APP0000001', version: 2 });
    expect(readCardToken(t.replace('.2.', '.3.'))).toBeNull();
  });
});
