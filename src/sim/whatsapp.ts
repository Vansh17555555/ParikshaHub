import { listen } from '../shared/http';
import { simulator } from './base';
import { Message, vendor } from './vendor';

const whatsapp: Message[] = [], email: Message[] = [];
const { a, control } = simulator({ dropRate: 0, receiptDelayMs: 2000, perSecond: 0, down: false }, () => { whatsapp.length = 0; email.length = 0; });
vendor(a, '', control, whatsapp);
vendor(a, '/email', { dropRate: 0, receiptDelayMs: 0, perSecond: 0, down: false }, email);
a.get('/audit', (_req, res) => { res.json({ messages: whatsapp, email }); });
listen(a);
