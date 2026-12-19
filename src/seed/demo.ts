import { audit } from '../runner/client';
import { num } from '../shared/config';
import { log } from '../shared/trace';
import { applicantId } from '../domain/sheet';
import { makeApplicants, makeKey } from './data';
import * as p from './pipeline';

/** Loads demo data. Every step can be repeated, so a run that stopped halfway continues where it was. */
async function main() {
  const n = process.env.SCALE ? Math.round(900_000 * num('SCALE', 0)) : num('DEMO_APPLICANTS', 300);
  if ((await audit('results')).publications.length) return log('demo data already present');
  log('seeding demo data', { applicants: n });
  const existing = (await audit('allocation')).applicants.length;
  const w = existing
    ? { seed: 42, n, ids: Array.from({ length: n }, (_, i) => applicantId(i + 1)), applicants: makeApplicants(n, 42), key: makeKey(42) }
    : await p.setup(n, 42);
  await p.payFees(w);
  const seats = (await p.allocate(w)).seats.length;
  await p.release(seats, 1_800_000);
  await p.uploadAll(w);
  const keys = async () => (await audit('scoring')).keys as { kind: string }[];
  if (!(await keys()).length) await p.provisionalKey(w);
  if (!(await keys()).some((k) => k.kind === 'final')) await p.finalKey(w);
  await p.scored(1_800_000);
  await p.publish((await p.normalise()).normVersion);
  log('demo data ready');
}
main().then(() => process.exit(0), (e) => { log('seed failed', { error: e.message }); process.exit(1); });
