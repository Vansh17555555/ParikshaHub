import { createHmac, scryptSync, timingSafeEqual, randomBytes } from 'node:crypto';
import { AUTH_SECRET } from './config';

export type Role = 'applicant' | 'centre' | 'hub' | 'controller' | 'examiner' | 'department' | 'admin';
export interface User { sub: string; role: Role; exp: number }

export const hmac = (data: string, secret = AUTH_SECRET) => createHmac('sha256', secret).update(data).digest('base64url');
export const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function sign(sub: string, role: Role, ttlSec = 12 * 3600): string {
  const body = Buffer.from(JSON.stringify({ sub, role, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  return `${body}.${hmac('session.' + body)}`;
}
export function verify(token: string): User | null {
  const [body, mac] = token.split('.');
  if (!body || !mac || !same(mac, hmac('session.' + body))) return null;
  const u = JSON.parse(Buffer.from(body, 'base64url').toString()) as User;
  return u.exp * 1000 > Date.now() ? u : null;
}

/** QR code content: signed, so nobody can make up a card. */
export const cardToken = (applicantId: string, version: number) => `${applicantId}.${version}.${hmac(`card.${applicantId}.${version}`)}`;
export function readCardToken(t: string) {
  const [applicantId, version, mac] = t.split('.');
  return mac && same(mac, hmac(`card.${applicantId}.${version}`)) ? { applicantId, version: Number(version) } : null;
}

export function hashPassword(p: string, salt = randomBytes(8).toString('hex')) {
  return `${salt}:${scryptSync(p, salt, 32).toString('hex')}`;
}
export const checkPassword = (p: string, stored: string) => same(hashPassword(p, stored.split(':')[0]), stored);
