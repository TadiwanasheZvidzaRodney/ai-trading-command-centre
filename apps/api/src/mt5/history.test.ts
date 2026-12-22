import { frameSeconds, mt5HistoryBatch, type HistoryBatch } from '@atc/shared';
import { describe, expect, it, vi } from 'vitest';
import type { Db } from 'mongodb';
import { saveHistory, readHistory, gaps, progress } from './history.js';
import type { Device } from './service.js';

const start = Date.UTC(2026, 11, 21, 12) / 1000;
const make = (offset: number) => ({
  brokerOpen: start + offset,
  open: '3010.00',
  high: '3012.00',
  low: '3009.00',
  close: '3011.00',
  tickVolume: '123456789012345678',
});
const batch: HistoryBatch = {
  version: 1,
  symbol: 'XAUUSD.a',
  digits: 2,
  offsetMinutes: 120,
  timeframe: 'M1',
  basis: 'bid',
  streamId: 'stream',
  generation: 1,
  revision: 0,
  bars: [make(0), make(60)],
};
const device: Device = {
  _id: 'demo',
  ownerId: 'test',
  name: 'Gold',
  symbol: batch.symbol,
  verifier: 'hash',
  generation: 1,
  stream: { id: 'stream', nonce: 'fixture', opened: 0 },
  last: null,
  quote: null,
};
const now = start * 1000;
const first = start - 7200;
type Doc = Record<string, unknown>;

function fake() {
  const changes: Doc[] = [];
  const candles = new Map<number, Doc>();
  let current = structuredClone(device);
  const session = {
    withTransaction: async (fn: () => Promise<void>) => {
      const original = structuredClone(current);
      const existing = new Map(candles);
      const length = changes.length;
      try {
        await fn();
      } catch (error) {
        current = original;
        changes.length = length;
        candles.clear();
        existing.forEach((v, k) => candles.set(k, v));
        throw error;
      }
    },
  };
  const updateOne = vi.fn(async (filter: Doc, update: { $set: Doc }) => {
    if (filter.verifier !== current.verifier || filter['stream.id'] !== current.stream?.id)
      return { matchedCount: 0 };
    const requested = filter['history.M1.revision'];
    if (
      typeof requested === 'number'
        ? requested !== current.history?.M1?.revision
        : !!current.history?.M1
    )
      return { matchedCount: 0 };
    current = { ...current, history: { M1: update.$set['history.M1'] } as Device['history'] };
    return { matchedCount: 1 };
  });
  const bulkWrite = vi.fn(async (ops: { replaceOne: { replacement: Doc } }[]) => {
    for (const op of ops) {
      const doc = op.replaceOne.replacement;
      candles.set(Number(doc.openUtc), doc);
    }
  });
  const db = {
    client: { withSession: (fn: (s: typeof session) => Promise<void>) => fn(session) },
    collection: (name: string) => {
      if (name === 'mt5_devices') return { updateOne };
      if (name === 'mt5_candle_revisions')
        return { insertMany: async (rows: Doc[]) => changes.push(...rows) };
      return {
        bulkWrite,
        find: (filter: { openUtc: { $in?: number[]; $gt: number } }) => {
          let result = [...candles.values()].filter(
            (c) =>
              filter.openUtc.$in?.includes(Number(c.openUtc)) ??
              Number(c.openUtc) > filter.openUtc.$gt,
          );
          const cursor = {
            toArray: async () => result,
            sort: () => cursor,
            limit: (n: number) => {
              result = result.slice(0, n);
              return cursor;
            },
          };
          return cursor;
        },
        findOne: async (filter: { openUtc: { $lte: number } }) => candles.get(filter.openUtc.$lte),
      };
    },
  } as unknown as Db;
  return { db, changes, candles, bulkWrite, updateOne, device: () => current };
}

describe('Observer closed candles', () => {
  it.each(['M1', 'M5', 'M15', 'H1'] as const)(
    'normalizes %s and rejects forming bars',
    async (timeframe) => {
      const step = frameSeconds[timeframe];
      const input = { ...batch, timeframe, bars: [make(0), make(step)] };
      expect(mt5HistoryBatch.safeParse(input).success).toBe(true);
      const f = fake();
      await expect(
        saveHistory(f.db, device, input, (first + 2 * step) * 1000 - 1),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(f.updateOne).not.toHaveBeenCalled();
      const result = await saveHistory(f.db, device, input, (first + 2 * step) * 1000);
      expect(result.through).toBe(first + step);
      expect(f.candles.get(first)).toMatchObject({
        brokerOpen: start,
        offsetMinutes: 120,
        basis: 'bid',
        tickVolume: make(0).tickVolume,
      });
    },
  );
  it('rejects malformed, unordered, duplicate, oversized and misaligned batches', () => {
    for (const patch of [
      { basis: 'mid' },
      { offsetMinutes: 999 },
      { bars: [make(1)] },
      { bars: [make(0), make(0)] },
      { bars: [make(60), make(0)] },
      { bars: [{ ...make(0), low: '3011.50' }] },
      { bars: [{ ...make(0), open: 'NaN' }] },
      { bars: [{ ...make(0), tickVolume: '-3' }] },
      { bars: Array.from({ length: 49 }, (_, i) => make(i * 60)) },
    ]) {
      expect(mt5HistoryBatch.safeParse({ ...batch, ...patch }).success).toBe(false);
    }
  });
  it('resumes after restart, recognizes retries and archives only corrected rows', async () => {
    const f = fake();
    const receipt = await saveHistory(f.db, device, batch, now);
    expect(await saveHistory(f.db, f.device(), batch, now)).toEqual(receipt);
    expect(await saveHistory(f.db, f.device(), { ...batch, bars: [] }, now)).toEqual(receipt);
    expect(f.bulkWrite).toHaveBeenCalledTimes(1);
    await expect(saveHistory(f.db, device, batch, now)).rejects.toMatchObject({ statusCode: 409 });
    await saveHistory(
      f.db,
      f.device(),
      { ...batch, revision: 1, bars: [{ ...make(0), close: '3010.99' }, make(60)] },
      now,
    );
    expect(f.changes).toHaveLength(1);
    expect(f.changes[0]).toMatchObject({ close: '3011.00', revision: 1 });
    expect(f.candles.get(first)).toMatchObject({ revision: 2, close: '3010.99' });
    expect(progress(f.device()).M1).not.toHaveProperty('digest');
    await expect(
      saveHistory(f.db, f.device(), { ...batch, basis: 'last', revision: 2 }, now),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
  it('rolls back a failed write and keeps gaps visible across pagination', async () => {
    const f = fake();
    f.bulkWrite.mockRejectedValueOnce(new Error('failed'));
    const data = { ...batch, bars: [make(0), make(180)] };
    await expect(saveHistory(f.db, device, data, now)).rejects.toMatchObject({ statusCode: 503 });
    expect(f.device().history).toBeUndefined();
    await saveHistory(f.db, device, data, now);
    const page = await readHistory(f.db, 'test', 'demo', 'M1', 0, 1);
    expect(page.next).toBe(first);
    const next = await readHistory(f.db, 'test', 'demo', 'M1', first, 1);
    expect(next.gaps).toEqual([
      { from: first + 60, until: first + 180, classification: 'unverified' },
    ]);
    expect(next.next).toBeNull();
    expect(gaps([{ openUtc: first }, { openUtc: first + 3600 }], 'H1')).toEqual([]);
  });
});
