import { audit } from '../runner/client';
import { num } from '../shared/config';
import { log } from '../shared/trace';
import { fullRun } from './pipeline';

// Loads demo data once. SCALE=0.01 means 1% of 9 lakh applicants.
async function main() {
  if ((await audit('allocation')).applicants.length) return log('demo data already present');
  const n = process.env.SCALE ? Math.round(900_000 * num('SCALE', 0)) : num('DEMO_APPLICANTS', 300);
  log('seeding demo data', { applicants: n });
  await fullRun(n, 42);
  log('demo data ready');
}
main().then(() => process.exit(0), (e) => { log('seed failed', { error: e.message }); process.exit(1); });
