// Pure and deterministic: the same input always gives the same seats.
export interface Candidate { id: string; prefs: string[]; appliedAt: number; needsGround: boolean; needsScribe: boolean }
export interface CentreShift {
  centreId: string; district: string; shift: number;
  capacity: number; groundCapacity: number; scribeCapacity: number; // seat numbers 1..groundCapacity are ground floor
  takenSeats?: number[]; scribeTaken?: number;
}
export interface Seat { applicantId: string; centreId: string; shift: number; seatNo: number; ground: boolean; scribe: boolean }
export interface Unallocated { applicantId: string; reason: string }

const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);

export function allocate(candidates: Candidate[], centres: CentreShift[]) {
  const byDistrict = new Map<string, { c: CentreShift; ground: number[]; upper: number[]; scribes: number }[]>();
  for (const c of [...centres].sort((a, b) => a.shift - b.shift || cmp(a.centreId, b.centreId))) {
    const taken = new Set(c.takenSeats ?? []);
    const ground: number[] = [], upper: number[] = [];
    for (let s = c.capacity; s >= 1; s--) if (!taken.has(s)) (s <= c.groundCapacity ? ground : upper).push(s);
    if (!byDistrict.has(c.district)) byDistrict.set(c.district, []);
    byDistrict.get(c.district)!.push({ c, ground, upper, scribes: c.scribeCapacity - (c.scribeTaken ?? 0) });
  }
  const turn = new Map<string, number>(); // rotate over a district's centre-shifts so shifts stay balanced
  const assigned: Seat[] = [];
  const done = new Set<string>();
  const order = [...candidates].sort((a, b) => a.appliedAt - b.appliedAt || cmp(a.id, b.id));
  // Accessibility needs first; inside each group: 1st preference by application time, then 2nd, then 3rd.
  for (const special of [true, false]) {
    const group = order.filter((x) => (x.needsGround || x.needsScribe) === special);
    for (let round = 0; round < 3; round++) {
      for (const x of group) {
        const list = !done.has(x.id) && byDistrict.get(x.prefs[round]);
        if (!list) continue;
        const start = turn.get(x.prefs[round]) ?? 0;
        for (let i = 0; i < list.length; i++) {
          const cs = list[(start + i) % list.length];
          if (x.needsScribe && cs.scribes <= 0) continue;
          const pool = x.needsGround ? cs.ground : cs.upper.length ? cs.upper : cs.ground;
          if (!pool.length) continue;
          const seatNo = pool.pop()!;
          if (x.needsScribe) cs.scribes--;
          assigned.push({ applicantId: x.id, centreId: cs.c.centreId, shift: cs.c.shift, seatNo, ground: seatNo <= cs.c.groundCapacity, scribe: x.needsScribe });
          done.add(x.id);
          turn.set(x.prefs[round], (start + i + 1) % list.length);
          break;
        }
      }
    }
  }
  const unallocated: Unallocated[] = order.filter((x) => !done.has(x.id)).map((x) => ({
    applicantId: x.id,
    reason: x.needsGround || x.needsScribe ? 'no suitable accessible seat in preferred districts' : 'preferred districts are full',
  }));
  return { assigned, unallocated };
}

/** Canonical text of an allocation, for comparing two runs byte by byte. */
export const canonical = (seats: { applicantId: string; centreId: string; shift: number; seatNo: number }[]) =>
  seats.map((s) => `${s.applicantId},${s.centreId},${s.shift},${s.seatNo}`).sort().join('\n');
