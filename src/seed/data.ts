import { rng } from '../domain/random';
import type { QuestionKey } from '../domain/scoring';

export const districts = Array.from({ length: 30 }, (_, i) => `Dist${String(i + 1).padStart(2, '0')}`);
export const departmentIds = Array.from({ length: 40 }, (_, i) => `D${String(i + 1).padStart(2, '0')}`);

export function makeApplicants(n: number, seed: number) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const first = r.int(30);
    return {
      name: `Demo Candidate ${i + 1}`,
      dob: `${1985 + r.int(20)}-${String(1 + r.int(12)).padStart(2, '0')}-${String(1 + r.int(28)).padStart(2, '0')}`,
      phone: `00000${String(i + 1).padStart(7, '0')}`,
      email: `candidate${i + 1}@example.invalid`,
      prefs: [districts[first], districts[(first + 1 + r.int(14)) % 30], districts[(first + 15 + r.int(14)) % 30]],
      needsGround: r.next() < 0.03,
      needsScribe: r.next() < 0.02,
      waiver: r.next() < 0.1,
      appliedAt: Date.UTC(2026, 8, 1) + i * 1000,
    };
  });
}

/** Two centres per district, sized to the number of applicants with room to re-seat after a cancellation. */
export function makeCentres(applicants: number) {
  const capacity = Math.max(8, Math.ceil((applicants * 1.6) / 180));
  return districts.flatMap((district, d) => [1, 2].map((k) => ({
    id: `C${String(d * 2 + k).padStart(3, '0')}`, name: `${district} Government School ${k}`, district,
    shifts: [1, 2, 3].map((shift) => ({ shift, capacity, groundCapacity: Math.max(2, Math.ceil(capacity * 0.3)), scribeCapacity: Math.max(2, Math.ceil(capacity * 0.2)) })),
  })));
}

export function makeKey(seed: number): Record<string, QuestionKey[]> {
  const r = rng(seed + 1);
  return Object.fromEntries([1, 2, 3].map((s) => [s, Array.from({ length: 150 }, () => ({ accept: [r.int(4)] }))]));
}

/** Answers for one candidate: ability decides how often the key's answer is marked. */
export function makeAnswers(seed: number, applicantNo: number, key: QuestionKey[]): number[][] {
  const r = rng(seed * 7919 + applicantNo);
  const ability = 0.3 + r.next() * 0.6;
  return key.map((q) => (r.next() < 0.1 ? [] : [r.next() < ability ? q.accept[0] : r.int(4)]));
}
