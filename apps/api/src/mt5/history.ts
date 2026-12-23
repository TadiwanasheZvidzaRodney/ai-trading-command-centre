import { frameSeconds, type HistoryBatch, type HistoryProgress, type Mt5Frame } from '@atc/shared';
import type { Db } from 'mongodb';
import { hashToken } from '../auth/session.js';
import { AppError, ForbiddenError, ValidationError } from '../errors.js';
import type { Device } from './service.js';

export type Checkpoint = HistoryProgress & { digest: string };
export type Candle = HistoryBatch['bars'][number] & {
  ownerId: string;
  deviceId: string;
  symbol: string;
  timeframe: Mt5Frame;
  openUtc: number;
  offsetMinutes: number;
  basis: HistoryBatch['basis'];
  digits: number;
  revision: number;
  recordedAt: string;
};
const conflict = () => new AppError(409, 'MT5_HISTORY_CONFLICT', 'Refresh the history checkpoint');
const unavailable = () =>
  new AppError(503, 'MT5_HISTORY_UNAVAILABLE', 'History storage unavailable');

export function progress(d: Device) {
  return Object.fromEntries(
    Object.entries(d.history ?? {}).map(([tf, c]) => [
      tf,
      {
        through: c.through,
        revision: c.revision,
        updatedAt: c.updatedAt,
        basis: c.basis,
      },
    ]),
  );
}

export function gaps(rows: { openUtc: number }[], timeframe: Mt5Frame) {
  const step = frameSeconds[timeframe];
  return rows.flatMap((row, i) => {
    const prev = rows[i - 1];
    if (!prev || row.openUtc === prev.openUtc + step) return [];
    return [
      { from: prev.openUtc + step, until: row.openUtc, classification: 'unverified' as const },
    ];
  });
}

export async function readHistory(
  db: Db,
  ownerId: string,
  deviceId: string,
  timeframe: Mt5Frame,
  after: number,
  limit: number,
) {
  const filter = { ownerId, deviceId, timeframe };
  try {
    const candles = db.collection<Candle>('mt5_candles');
    const rows = await candles
      .find(
        { ...filter, openUtc: { $gt: after } },
        { projection: { _id: 0, ownerId: 0, deviceId: 0 } },
      )
      .sort({ openUtc: 1 })
      .limit(limit + 1)
      .toArray();
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const prev = after
      ? await candles.findOne({ ...filter, openUtc: { $lte: after } }, { sort: { openUtc: -1 } })
      : null;
    return {
      timeframe,
      rows,
      gaps: gaps(prev ? [prev, ...rows] : rows, timeframe),
      next: hasMore ? rows.at(-1)?.openUtc : null,
    };
  } catch {
    throw unavailable();
  }
}

export async function saveHistory(db: Db, d: Device, b: HistoryBatch, now = Date.now()) {
  if (b.symbol !== d.symbol) throw new ForbiddenError('Unpaired symbol');
  if (!d.verifier || !d.stream || b.streamId !== d.stream.id || d.generation !== b.generation)
    throw conflict();
  const tf = b.timeframe;
  const checkpoint = d.history?.[tf];
  const revision = checkpoint?.revision ?? 0;
  const through = checkpoint?.through ?? 0;
  if (checkpoint && checkpoint.basis !== b.basis)
    throw new ValidationError('Chart price basis changed');
  const digest = hashToken(JSON.stringify(b));
  if (!b.bars.length || checkpoint?.digest === digest) return { revision, through };
  if (revision !== b.revision) throw conflict();
  const recordedAt = new Date(now).toISOString();
  const scope = { deviceId: d._id, ownerId: d.ownerId, timeframe: tf, symbol: d.symbol };
  const rows = b.bars.map((bar) => {
    const openUtc = bar.brokerOpen - b.offsetMinutes * 60;
    if (openUtc + frameSeconds[tf] > Math.floor(now / 1000))
      throw new ValidationError('Bar has not closed');
    return {
      ...scope,
      ...bar,
      openUtc,
      offsetMinutes: b.offsetMinutes,
      basis: b.basis,
      digits: b.digits,
    };
  });
  const next: Checkpoint = {
    revision: revision + 1,
    through: Math.max(through, rows.at(-1)!.openUtc),
    updatedAt: recordedAt,
    digest,
    basis: b.basis,
  };
  // Fence device rotation, restarts and competing writers in the same
  // transaction that persists corrections and advances the high-water mark.
  const key = 'history.' + tf;
  try {
    await db.client.withSession((session) =>
      session.withTransaction(
        async () => {
          const gate = await db.collection<Device>('mt5_devices').updateOne(
            {
              _id: d._id,
              ownerId: d.ownerId,
              verifier: d.verifier,
              generation: d.generation,
              'stream.id': b.streamId,
              [key + '.revision']: checkpoint ? revision : { $exists: false },
            },
            { $set: { [key]: next } },
            { session },
          );
          if (!gate.matchedCount) throw conflict();
          const candles = db.collection<Candle>('mt5_candles');
          const old = await candles
            .find({ ...scope, openUtc: { $in: rows.map((row) => row.openUtc) } }, { session })
            .toArray();
          const byTime = new Map(old.map((row) => [row.openUtc, row]));
          const updates = rows.flatMap((row) => {
            const prior = byTime.get(row.openUtc);
            if (prior && Object.entries(row).every(([k, v]) => prior[k as keyof Candle] === v))
              return [];
            return [
              {
                replaceOne: {
                  filter: { ...scope, openUtc: row.openUtc },
                  replacement: { ...row, revision: (prior?.revision ?? 0) + 1, recordedAt },
                  upsert: true,
                },
              },
            ];
          });
          const changed = old.filter((row) =>
            updates.some((u) => u.replaceOne.filter.openUtc === row.openUtc),
          );
          if (changed.length)
            await db.collection('mt5_candle_revisions').insertMany(
              changed.map((row) => {
                const { _id, ...fields } = row;
                return { ...fields, originalId: _id, supersededAt: recordedAt };
              }),
              { session },
            );
          if (updates.length) await candles.bulkWrite(updates, { session });
        },
        {
          writeConcern: { w: 'majority' },
          readConcern: { level: 'snapshot' },
          readPreference: 'primary',
        },
      ),
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unavailable();
  }
  return { revision: next.revision, through: next.through };
}
