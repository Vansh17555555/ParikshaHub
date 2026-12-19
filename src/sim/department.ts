import { listen } from '../shared/http';
import { hmac, same } from '../shared/auth';
import { simulator } from './base';

const received: any[] = [];
const { a, control } = simulator({ down: [] as string[] }, () => { received.length = 0; });

a.post('/hook/:dept', (req, res) => {
  const dept = req.params.dept;
  if (control.down.includes(dept)) return void res.status(503).json({ error: 'down' });
  // How a department checks a notification: HMAC-SHA256(secret, timestamp + "." + body), base64url.
  const expected = hmac(`${req.header('x-timestamp')}.${JSON.stringify(req.body)}`, `secret-${dept}`);
  if (!same(expected, req.header('x-signature') ?? '')) return void res.status(401).json({ error: 'bad signature' });
  if (!received.some((r) => r.dept === dept && r.body.id === req.body.id)) received.push({ dept, body: req.body });
  res.json({ ok: true });
});
a.get('/audit', (_req, res) => { res.json({ received }); });
listen(a);
