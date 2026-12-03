// Self-contained Demo Booking Engine (active ONLY when DEMO_BOOKING_ENGINE=on and SUPABASE_URL is unset).
// Persists demo bookings across serverless invocations via HMAC-SHA256 signed HttpOnly cookies + in-memory cache.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { RpcError, baseUrl } from './db.js';

export interface DemoBooking {
  kode: string;
  status: 'menunggu_bayar' | 'lunas' | 'batal' | 'kedaluwarsa';
  room_code: string;
  room_nama: string;
  checkin: string;
  checkout: string;
  jumlah_kamar: number;
  dewasa: number;
  anak: number;
  nama: string;
  wa: string;
  email: string | null;
  catatan: string | null;
  voucher: string | null;
  voucher_kode: string | null;
  diskon: number;
  diskon_voucher: number;
  subtotal_kamar: number;
  rincian: { tanggal: string; harga: number }[];
  addons: { kode: string; nama: string; satuan: string; harga: number; qty: number; subtotal: number }[];
  total_addons: number;
  pajak: number;
  pajak_persen: number;
  jam_checkin: string;
  jam_checkout: string;
  total: number;
  sumber: 'web';
  expires_at: string;
  bayar_sampai: string;
  paid_at: string | null;
  bukti: {
    invoice: string;
    dibayar_pada: string | null;
    metode: string;
    penyedia: string;
    email_ada: boolean;
  } | null;
  pg_ref: string | null;
  pg_payload: Record<string, unknown> | null;
  precheckin: Record<string, unknown> | null;
  created_at: string;
}

const DEMO_ROOMS = [
  { code: 'sup_sv', nama: 'Superior Sea View', unit: 7, weekday: 1300000, weekend: 1550000 },
  { code: 'sup_gv', nama: 'Superior Garden View', unit: 9, weekday: 1260000, weekend: 1490000 },
  { code: 'dlx_sv', nama: 'Deluxe Sea View', unit: 8, weekday: 1450000, weekend: 1750000 },
  { code: 'dlx_gv', nama: 'Deluxe Garden View', unit: 5, weekday: 1350000, weekend: 1650000 },
  { code: 'suite_sv', nama: 'Suite Sea View', unit: 1, weekday: 2250000, weekend: 2850000 },
];

const DEMO_ADDONS = [
  { kode: 'extra_bed', nama: 'Extra Bed + Sarapan', harga: 350000, satuan: 'malam', per_malam: true, maks: 2, min_hari: 0, kuota_harian: null },
  { kode: 'floating_breakfast', nama: 'Floating Breakfast (2 pax)', harga: 250000, satuan: 'paket', per_malam: false, maks: 4, min_hari: 0, kuota_harian: 5 },
  { kode: 'romantic_dinner', nama: 'Romantic Coastal Dinner', harga: 750000, satuan: 'paket', per_malam: false, maks: 2, min_hari: 2, kuota_harian: 3 },
  { kode: 'rooftop_bbq', nama: 'Private Rooftop BBQ', harga: 550000, satuan: 'paket', per_malam: false, maks: 2, min_hari: 1, kuota_harian: 3 },
  { kode: 'jeep_adventure', nama: 'H One Coastal Jeep Adventure', harga: 650000, satuan: 'trip', per_malam: false, maks: 3, min_hari: 0, kuota_harian: 4 },
];

const DEMO_VOUCHERS: Record<string, { tipe: 'persen' | 'nominal'; nilai: number; minMalam: number }> = {
  SENJA10: { tipe: 'persen', nilai: 10, minMalam: 1 },
  HONEYMOON200: { tipe: 'nominal', nilai: 200000, minMalam: 2 },
};

const memStore = new Map<string, DemoBooking>();

function signKey(): string {
  return process.env.BOOKING_SECRET || 'hone-resort-demo-ephemeral-signing-key-v1';
}

function signPayload(b64: string): string {
  return createHmac('sha256', signKey()).update(b64).digest('base64url');
}

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(new Uint8Array(x), new Uint8Array(y));
}

function cookieName(kode: string): string {
  return `hone_demo_${kode.replace(/[^A-Z0-9]/gi, '_')}`;
}

function readCookie(req: VercelRequest, name: string): string | null {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export function saveDemoBooking(res: VercelResponse, booking: DemoBooking): void {
  memStore.set(booking.kode, booking);
  const b64 = Buffer.from(JSON.stringify(booking), 'utf8').toString('base64url');
  const sig = signPayload(b64);
  const secure = process.env.VERCEL_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${cookieName(booking.kode)}=${encodeURIComponent(`${b64}.${sig}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`,
  );
}

export function loadDemoBooking(req: VercelRequest, kode: string): DemoBooking | null {
  const rawCookie = readCookie(req, cookieName(kode));
  if (rawCookie) {
    const dot = rawCookie.lastIndexOf('.');
    if (dot > 0) {
      const b64 = rawCookie.slice(0, dot);
      const sig = rawCookie.slice(dot + 1);
      if (safeEq(signPayload(b64), sig)) {
        try {
          const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as DemoBooking;
          memStore.set(kode, parsed);
          return parsed;
        } catch {
          // fall through to memory cache
        }
      }
    }
  }
  return memStore.get(kode) ?? null;
}

function dateList(from: string, to: string): string[] {
  const out: string[] = [];
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  for (let d = new Date(start); d < end && out.length < 365; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function nightRate(room: (typeof DEMO_ROOMS)[number], isoDate: string): number {
  const dow = new Date(`${isoDate}T00:00:00Z`).getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  return dow === 5 || dow === 6 ? room.weekend : room.weekday;
}

function roomStock(room: (typeof DEMO_ROOMS)[number], isoDate: string): number {
  const day = Number(isoDate.slice(8, 10));
  if (room.code === 'suite_sv') return day % 5 === 0 ? 0 : 1;
  return Math.max(1, room.unit - (day % 3));
}

export function demoSetting() {
  return {
    pajak_persen: 10,
    pajak_termasuk: true,
    jam_checkin: '14:00:00',
    jam_checkout: '12:00:00',
    whatsapp: '628112840900',
    hold_web_menit: 30,
    min_malam_default: 1,
    maks_malam_default: 14,
    jendela_bulan: 4,
    jendela_hari: 180,
    kapasitas_kamar: 2,
    extra_bed_maks: 2,
    kebijakan_pembatalan: 'Pembayaran reservasi online bersifat non-refundable. Perubahan tanggal dapat diajukan H-7 sesuai ketersediaan kamar.',
    kamar: DEMO_ROOMS.map(r => ({ kode: r.code, nama: r.nama, unit: r.unit, tampil_web: true })),
    addons: DEMO_ADDONS,
    aturan: [],
    demo_mode: true,
    voucher_demo: ['SENJA10', 'HONEYMOON200'],
  };
}

export function demoAvailability(from: string, to: string) {
  const endInclusive = new Date(`${to}T00:00:00Z`);
  endInclusive.setUTCDate(endInclusive.getUTCDate() + 1);
  const dates = dateList(from, endInclusive.toISOString().slice(0, 10));
  const rows: {
    tanggal: string;
    room_code: string;
    harga: number;
    harga_normal: number | null;
    sisa: number;
    terjual: number;
    min_malam: number | null;
    tutup_checkin: boolean;
    tutup_checkout: boolean;
    libur: boolean;
  }[] = [];
  for (const tanggal of dates) {
    const dow = new Date(`${tanggal}T00:00:00Z`).getUTCDay();
    for (const r of DEMO_ROOMS) {
      const sisa = roomStock(r, tanggal);
      rows.push({
        tanggal,
        room_code: r.code,
        harga: nightRate(r, tanggal),
        harga_normal: null,
        sisa,
        terjual: Math.max(0, r.unit - sisa),
        min_malam: null,
        tutup_checkin: false,
        tutup_checkout: false,
        libur: dow === 0 || dow === 6,
      });
    }
  }
  return rows;
}

export function demoQuote(roomCode: string, checkin: string, checkout: string, qty: number, voucher: string | null) {
  const room = DEMO_ROOMS.find(r => r.code === roomCode);
  if (!room) throw new RpcError('INPUT_TIDAK_VALID', 400);
  const nights = dateList(checkin, checkout);
  if (nights.length < 1 || nights.length > 30) throw new RpcError('TANGGAL_TIDAK_VALID', 400);
  const jumlah = Math.max(1, Math.min(room.unit, Math.floor(qty) || 1));

  const perMalam = nights.map(t => {
    const sisa = roomStock(room, t);
    const harga = nightRate(room, t);
    return { tanggal: t, harga, sisa, cukup: sisa >= jumlah };
  });
  if (perMalam.some(m => !m.cukup)) throw new RpcError('STOK_HABIS', 409);

  const subtotal = perMalam.reduce((s, m) => s + m.harga * jumlah, 0);
  let diskonVoucher = 0;
  let appliedVoucher: string | null = null;
  if (voucher) {
    const v = DEMO_VOUCHERS[voucher.toUpperCase()];
    if (!v) throw new RpcError('VOUCHER_TIDAK_ADA', 409);
    if (nights.length < v.minMalam) throw new RpcError('VOUCHER_MIN_MALAM', 409, String(v.minMalam));
    diskonVoucher = v.tipe === 'persen' ? Math.round((subtotal * v.nilai) / 100) : Math.min(subtotal - 10000, v.nilai);
    appliedVoucher = voucher.toUpperCase();
  }

  return {
    room_code: room.code,
    room_nama: room.nama,
    checkin,
    checkout,
    malam: nights.length,
    jumlah_kamar: jumlah,
    per_malam: perMalam,
    rincian: perMalam.map(m => ({ tanggal: m.tanggal, harga: m.harga })),
    subtotal,
    voucher: appliedVoucher ? { kode: appliedVoucher, diskon: diskonVoucher } : null,
    voucher_kode: appliedVoucher,
    diskon: diskonVoucher,
    diskon_voucher: diskonVoucher,
    total: Math.max(0, subtotal - diskonVoucher),
  };
}

export function demoAddonSisa() {
  return Object.fromEntries(DEMO_ADDONS.filter(a => a.kuota_harian !== null).map(a => [a.kode, a.kuota_harian]));
}

export function demoCreateBooking(req: VercelRequest, res: VercelResponse, body: Record<string, any>) {
  const q = demoQuote(
    String(body.room_code),
    String(body.checkin),
    String(body.checkout),
    Number(body.jumlah_kamar) || 1,
    body.voucher ? String(body.voucher).trim().toUpperCase() : null,
  );
  const nama = String(body.nama || '').trim().slice(0, 120);
  const wa = String(body.wa || '').trim().slice(0, 30);
  if (!nama || wa.replace(/\D/g, '').length < 9) throw new RpcError('DATA_TAMU_TIDAK_LENGKAP', 400);

  const reqAddons = Array.isArray(body.addons) ? body.addons : [];
  const addons = reqAddons
    .map((a: any) => {
      const def = DEMO_ADDONS.find(d => d.kode === a?.kode);
      const qty = Math.max(0, Math.min(def?.maks ?? 5, Math.floor(Number(a?.qty) || 0)));
      if (!def || qty <= 0) return null;
      const mult = def.per_malam ? q.malam : 1;
      return { kode: def.kode, nama: def.nama, satuan: def.satuan, harga: def.harga, qty, subtotal: def.harga * qty * mult };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const totalAddons = addons.reduce((s, a) => s + a.subtotal, 0);
  const grandTotal = q.total + totalAddons;
  const pajak = Math.round(grandTotal - grandTotal / 1.1);

  const kode = `HON-${randomBytes(5).toString('hex').toUpperCase()}`;
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const payUntil = new Date(Date.now() + 15 * 60_000).toISOString();
  const booking: DemoBooking = {
    kode,
    status: 'menunggu_bayar',
    room_code: q.room_code,
    room_nama: q.room_nama,
    checkin: q.checkin,
    checkout: q.checkout,
    jumlah_kamar: q.jumlah_kamar,
    dewasa: Math.max(1, Math.min(20, Number(body.dewasa) || 2)),
    anak: Math.max(0, Math.min(20, Number(body.anak) || 0)),
    nama,
    wa,
    email: body.email ? String(body.email).trim().slice(0, 160) : null,
    catatan: body.catatan ? String(body.catatan).trim().slice(0, 1000) : null,
    voucher: q.voucher_kode,
    voucher_kode: q.voucher_kode,
    diskon: q.diskon_voucher,
    diskon_voucher: q.diskon_voucher,
    subtotal_kamar: q.subtotal,
    rincian: q.rincian,
    addons,
    total_addons: totalAddons,
    pajak,
    pajak_persen: 10,
    jam_checkin: '14:00:00',
    jam_checkout: '12:00:00',
    total: grandTotal,
    sumber: 'web',
    expires_at: expiresAt,
    bayar_sampai: payUntil,
    paid_at: null,
    bukti: null,
    pg_ref: `INV-${kode}`,
    pg_payload: null,
    precheckin: null,
    created_at: new Date().toISOString(),
  };

  saveDemoBooking(res, booking);
  const base = baseUrl(req);
  return { kode: booking.kode, payUrl: `${base}/api/payment/mock?kode=${encodeURIComponent(booking.kode)}` };
}
