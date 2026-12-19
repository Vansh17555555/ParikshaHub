import { redis } from './redis';

// Test-only throttle so that a worker can be killed "halfway" even at small scale.
export async function chaosDelay(what: string) {
  const ms = Number(await redis().get(`chaos:${what}:delayMs`));
  if (ms > 0) await new Promise((r) => setTimeout(r, ms));
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
