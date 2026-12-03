// Supabase RPC helper for the booking engine. Files under api/_lib are not deployed as functions.
import type { VercelRequest, VercelResponse } from '@vercel/node';

export class RpcError extends Error {
  code: string;
  status: number;
  detail?: string;
  constructor(code: string, status: number, detail?: string) {
    super(code);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export async function rpc<T = any>(fn: string, args: Record<string, unknown>): Promise<T> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new RpcError('CONFIG', 500, 'SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY belum di-set');

  const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    // raise exception 'STOK_HABIS' in SQL arrives as { message: 'STOK_HABIS', details: ... }
    const code = String(data?.message ?? 'DB_ERROR');
    const known = /^[A-Z_]+$/.test(code);
    if (!known) console.error(`[rpc:${fn}]`, res.status, text);
    throw new RpcError(known ? code : 'DB_ERROR', known ? 409 : 502, data?.details ?? undefined);
  }
  return data as T;
}

export function secret(): string {
  const s = process.env.BOOKING_SECRET;
  if (!s) throw new RpcError('CONFIG', 500, 'BOOKING_SECRET belum di-set');
  return s;
}

// Resolve canonical site base URL without trusting arbitrary spoofed Host headers.
export function baseUrl(req: VercelRequest): string {
  const configured = (process.env.APP_URL || process.env.PUBLIC_SITE_URL || '').trim();
  if (configured && /^https?:\/\//i.test(configured)) return configured.replace(/\/$/, '');
  if (process.env.VERCEL_ENV === 'production' && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.replace(/^https?:\/\//i, '').replace(/\/$/, '')}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL.replace(/^https?:\/\//i, '').replace(/\/$/, '')}`;
  }
  const host = String(req.headers.host || '').trim();
  if (/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host)) return `http://${host}`;
  if (/^[a-z0-9-]+\.vercel\.app$/i.test(host)) return `https://${host}`;
  throw new RpcError('CONFIG', 500, 'APP_URL belum di-set');
}

// The booking engine stays dark on production until BOOKING_ENGINE=on is set there.
export function engineEnabled(): boolean {
  return process.env.BOOKING_ENGINE === 'on' || demoEngineEnabled();
}

// Self-contained demo booking mode: active ONLY when explicitly enabled and no real Supabase URL is configured.
export function demoEngineEnabled(): boolean {
  return process.env.DEMO_BOOKING_ENGINE === 'on' && !process.env.SUPABASE_URL;
}

// Lightweight per-IP sliding-window rate limiter to protect public booking & tracking routes.
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function clientIp(req: VercelRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  if (raw) return raw.split(',')[0].trim().slice(0, 64);
  const realIp = req.headers['x-real-ip'];
  return (Array.isArray(realIp) ? realIp[0] : realIp || 'unknown').slice(0, 64);
}

export function enforceRateLimit(req: VercelRequest, scope: string, maxRequests: number, windowMs: number): void {
  const now = Date.now();
  const key = `${scope}:${clientIp(req)}`;
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    if (rateBuckets.size > 2000) {
      for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
    }
    return;
  }
  if (entry.count >= maxRequests) throw new RpcError('RATE_LIMITED', 429);
  entry.count += 1;
}

export function sendError(res: VercelResponse, err: unknown) {
  if (err instanceof RpcError) {
    if (err.code === 'CONFIG') console.error('[booking] config:', err.detail);
    return res.status(err.status).json({ error: err.code, detail: err.code === 'CONFIG' ? undefined : err.detail });
  }
  console.error('[booking]', err);
  return res.status(500).json({ error: 'SERVER_ERROR' });
}

// Room types live in the room_type table (admin "Kamar"); the DB rejects unknown or hidden codes.
export const isRoomCode = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_]{2,30}$/.test(v);

export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
