// Every scenario as an automated test, against the running stack. Fails if the scenario or any invariant fails.
import { describe, expect, it } from 'vitest';
import { runScenario } from '../src/runner/cli';
import { scenarios } from '../src/runner/scenarios';

describe('scenarios end to end', () => {
  for (const id of Object.keys(scenarios).map(Number)) {
    it(`scenario ${id}: ${scenarios[id].title}`, async () => {
      expect(await runScenario(id, 42, 200)).toMatchObject({ passed: true, error: '' });
    }, 300_000);
  }
});
