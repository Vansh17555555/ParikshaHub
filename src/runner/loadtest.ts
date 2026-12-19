import autocannon from 'autocannon';
import { fullRun, reset } from '../seed/pipeline';
import { api, audit, kill, start, token, waitFor, gatewayUrl } from './client';
import { serviceUrl } from '../shared/config';

/** Result lookups at rising concurrency, then again with the scoring services stopped. */
export async function loadtest(size: number, seed: number): Promise<number> {
  await reset();
  console.log(`preparing ${size} published results...`);
  await fullRun(size, seed);
  const ids: string[] = (await audit('results')).rows.map((r: any) => r.applicantId);
  const tokens = ids.slice(0, 500).map((id) => token(id, 'applicant'));
  await waitFor('publication', () => api('/api/results/me', tokens[0]));

  const step = async (label: string, base: string, path: string, connections: number) => {
    const r = await autocannon({ url: `${base}${path}`, connections, duration: 10, requests: tokens.map((headers) => ({ method: 'GET' as const, path, headers })) });
    console.log(`${label.padEnd(34)} c=${String(connections).padStart(4)}  ${String(Math.round(r.requests.average)).padStart(5)} req/s  p50 ${r.latency.p50} ms  p97.5 ${r.latency.p97_5} ms  p99 ${r.latency.p99} ms  errors ${r.errors}  timeouts ${r.timeouts}  non-2xx ${r.non2xx}`);
  };
  for (const c of [10, 50, 100, 200, 500, 1000]) await step('through gateway', gatewayUrl, '/api/results/me', c);
  await step('results service direct', serviceUrl('results'), '/me', 200);
  await kill('scoring');
  await kill('worker-scoring');
  try {
    await step('gateway, scoring STOPPED', gatewayUrl, '/api/results/me', 100);
  } finally {
    await start('scoring');
    await start('worker-scoring');
  }
  return 0;
}
