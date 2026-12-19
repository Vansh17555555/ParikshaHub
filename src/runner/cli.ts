import { spawnSync } from 'node:child_process';
import { reset } from '../seed/pipeline';
import { redis } from '../shared/redis';
import { checkInvariants } from './invariants';
import { scenarios } from './scenarios';
import { control, start } from './client';
import { loadtest } from './loadtest';

const arg = (name: string, d: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};

export async function runScenario(id: number, seed: number, n: number) {
  const s = scenarios[id];
  console.log(`\n=== Scenario ${id}: ${s.title}  (seed ${seed}, ${n} applicants)`);
  const t = Date.now();
  let error = '';
  try {
    await reset();
    await s.run(seed, n, (m) => console.log(`  - ${m}`));
  } catch (e: any) {
    error = e.message;
    console.log(`  ! ${error}`);
  }
  // Undo injected faults before judging, so stopped containers do not stay stopped.
  for (const c of ['scoring', 'worker-scoring', 'worker-admitcards']) await start(c).catch(() => {});
  const keys = await redis().keys('chaos:*');
  if (keys.length) await redis().del(...keys);
  await control('sim-department', { down: [] });
  await new Promise((r) => setTimeout(r, 3000));
  const checks = await checkInvariants();
  for (const c of checks) console.log(`  invariant ${String(c.id).padStart(2)} ${c.status.padEnd(4)} ${c.name} - ${c.detail}`);
  const passed = !error && checks.every((c) => c.status !== 'FAIL');
  console.log(`=== Scenario ${id}: ${passed ? 'PASS' : 'FAIL'} in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return { id, title: s.title, passed, error };
}

async function main(): Promise<number> {
  const [cmd, what] = process.argv.slice(2);
  const seed = arg('seed', 42);
  if (cmd === 'test') return spawnSync('npx', ['vitest', 'run', ...process.argv.slice(3)], { stdio: 'inherit' }).status ?? 1;
  if (cmd === 'loadtest') return loadtest(arg('size', 1000), seed);
  if (cmd === 'scenario') {
    const ids = what === 'all' || !what ? Object.keys(scenarios).map(Number) : [Number(what)];
    if (ids.some((i) => !scenarios[i])) { console.log(`scenarios: ${Object.keys(scenarios).join(', ')}, all`); return 1; }
    const results = [];
    for (const id of ids) results.push(await runScenario(id, seed, arg('size', 200)));
    console.log('\nscenario  result  title');
    for (const r of results) console.log(`${String(r.id).padStart(8)}  ${r.passed ? 'PASS  ' : 'FAIL  '}  ${r.title}`);
    return results.every((r) => r.passed) ? 0 : 1;
  }
  console.log('usage: tools scenario <n|all> [--seed 42] [--size 200] | tools test | tools loadtest [--size 1000]');
  return 1;
}

if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
