import { app, json } from '../shared/http';

// Simulators keep their state in memory; /reset clears it and /control sets failure switches.
export function simulator<C extends object>(defaults: C, onReset: () => void) {
  const a = app();
  const control = { ...defaults };
  a.use(json);
  a.post('/control', (req, res) => { Object.assign(control, req.body); res.json(control); });
  a.post('/reset', (_req, res) => { Object.assign(control, defaults); onReset(); res.json({ ok: true }); });
  return { a, control };
}
