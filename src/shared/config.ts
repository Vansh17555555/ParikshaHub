export const env = (k: string, d = ''): string => process.env[k] ?? d;
export const num = (k: string, d: number): number => Number(process.env[k] ?? d);
// Small servers poll less often: every background interval is multiplied by this.
export const POLL_SCALE = num('POLL_SCALE', 1);
export const SERVICE = env('SERVICE', 'unknown');
export const AUTH_SECRET = env('AUTH_SECRET', 'local-dev-auth-secret');
export const INTERNAL_KEY = env('INTERNAL_KEY', 'local-dev-internal-key');
export const serviceUrl = (name: string) => env(`${name.toUpperCase()}_URL`, `http://${name}:3000`);
