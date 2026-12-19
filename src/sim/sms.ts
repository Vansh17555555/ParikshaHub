import { listen } from '../shared/http';
import { simulator } from './base';
import { Message, vendor } from './vendor';

const log: Message[] = [];
// 100 a second, about 2% silently dropped. The limit is counted on real time.
const { a, control } = simulator({ dropRate: 0.02, receiptDelayMs: 0, perSecond: 100, down: false }, () => { log.length = 0; });
vendor(a, '', control, log);
a.get('/audit', (_req, res) => { res.json({ messages: log }); });
listen(a);
