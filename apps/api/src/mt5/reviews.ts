import { z } from 'zod';
import type { Db } from 'mongodb';
import type { CalendarService } from '@atc/economic-calendar';
import { ledger } from './reconcile.js';
import { newsGate } from './atc001.js';
import { AppError } from '../errors.js';
import type { Candle } from './history.js';
export const review = z.strictObject({
  id: z.string().length(64),
  revision: z.int().nonnegative(),
  strategy: z.string().trim().min(1).max(80),
  setup: z.boolean(),
  risk: z.boolean(),
  discipline: z.boolean(),
  initialRisk: z.number().positive().max(1e12).min(0.00000001).nullable(),
  note: z.string().trim().max(500),
});
export type Review = z.infer<typeof review>;
export const reviews = (db: Db) =>
  db.collection<Review & { ownerId: string; _id: string }>('mt5_reviews');
export async function saveReview(db: Db, ownerId: string, deviceId: string, input: unknown) {
  const data = review.parse(input);
  const { trades } = await ledger(db, ownerId, deviceId);
  if (!trades.some((t) => t.id === data.id))
    throw new AppError(404, 'MT5_TRADE', 'Trade not found');
  try {
    const saved = await reviews(db).updateOne(
      { _id: data.id, ownerId, revision: data.revision },
      { $set: { ...data, ownerId, revision: data.revision + 1 } },
      { upsert: data.revision === 0 },
    );
    if (saved.matchedCount || saved.upsertedCount) return { saved: true };
  } catch (e) {
    if (!(e && typeof e === 'object' && 'code' in e && e.code === 11000)) throw e;
  }
  throw new AppError(409, 'REVIEW_CONFLICT', 'Review changed. Refresh before editing.');
}
export async function report(
  db: Db,
  ownerId: string,
  deviceId: string,
  calendar: CalendarService,
  minutes: number,
) {
  const book = await ledger(db, ownerId, deviceId);
  const times = book.trades.map((t) => Math.floor(t.opened / 300000) * 300);
  const [notes, bars, feed] = await Promise.all([
    reviews(db)
      .find(
        { ownerId, _id: { $in: book.trades.map((t) => t.id) } },
        { projection: { ownerId: 0, _id: 0 } },
      )
      .toArray(),
    db
      .collection<Candle>('mt5_candles')
      .find(
        { ownerId, deviceId, timeframe: 'M5', brokerOpen: { $in: times } },
        { projection: { symbol: 1, brokerOpen: 1, offsetMinutes: 1 } },
      )
      .toArray(),
    calendar.getCalendar({ limit: 500 }).catch(() => null),
  ]);
  const offsets = new Map<string, number | null>();
  for (const b of bars) {
    const key = b.symbol + '/' + b.brokerOpen;
    offsets.set(key, offsets.has(key) ? null : b.offsetMinutes);
  }
  const gate = newsGate(feed, Date.now() / 1000, minutes);
  const byId = new Map(notes.map((n) => [n.id, n]));
  return {
    ...book,
    trades: book.trades.map((t, i) => {
      const offset = offsets.get(t.symbol + '/' + times[i]);
      const utc = offset === undefined || offset === null ? null : t.opened - offset * 60000;
      const news = utc === null ? 'calendar unavailable' : gate(utc / 1000);
      const note = byId.get(t.id);
      return {
        ...t,
        utc,
        news,
        review: note ?? null,
        netR: note?.initialRisk ? Number(t.net) / note.initialRisk : null,
      };
    }),
  };
}
