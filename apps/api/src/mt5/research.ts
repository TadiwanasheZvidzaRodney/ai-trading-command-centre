import { scan } from './atc001.js';
import { alertId } from './scanner.js';
import { createHash } from 'node:crypto';
import { frameSeconds, type CandleSeries, type Mt5Frame } from '@atc/shared';
import { TechnicalAnalysisService } from '@atc/technical-analysis';
import type { Db } from 'mongodb';
import { AppError } from '../errors.js';
import { gaps, type Candle } from './history.js';
import type { ObserverService } from './service.js';

const frames = { M1: '1m', M5: '5m', M15: '15m', H1: '1h' } as const;
const unavailable = () =>
  new AppError(503, 'MT5_RESEARCH_UNAVAILABLE', 'No connected MT5 history available');
type Reader = Pick<ObserverService, 'read'>;

export async function research(
  db: Db,
  devices: Reader,
  owner: string,
  id: string,
  tf: Mt5Frame,
  limit: number,
) {
  const device = await devices.read(owner, id);
  const checkpoint = device.history[tf];
  if (device.state !== 'connected' || !checkpoint) throw unavailable();
  const symbol = device.symbol;
  const filter = { ownerId: owner, deviceId: id, symbol, timeframe: tf };
  try {
    const rows = (
      await db
        .collection<Candle>('mt5_candles')
        .find(filter)
        .sort({ openUtc: -1 })
        .limit(limit)
        .toArray()
    ).reverse();
    const first = rows[0],
      last = rows.at(-1);
    const now = Date.now();
    if (
      !first ||
      !last ||
      last.openUtc !== checkpoint.through ||
      (last.openUtc + frameSeconds[tf]) * 1000 > now ||
      rows.some(
        (r, i) =>
          r.basis !== checkpoint.basis ||
          r.digits !== last.digits ||
          (i > 0 && r.openUtc <= rows[i - 1]!.openUtc),
      )
    )
      throw unavailable();
    const timeframe = frames[tf];
    const series: CandleSeries = {
      instrument: 'XAU/USD',
      timeframe,
      provider: { id: 'mt5', displayName: 'MT5 · ' + symbol, quality: 'delayed' },
      candles: rows.map((r) => ({
        time: r.openUtc * 1000,
        open: Number(r.open),
        high: Number(r.high),
        low: Number(r.low),
        close: Number(r.close),
        volume: Number.isSafeInteger(Number(r.tickVolume)) ? Number(r.tickVolume) : null,
        complete: true,
      })),
      quality: 'delayed',
      proxy: false,
      fetchedAt: new Date(now).toISOString(),
      from: new Date(first.openUtc * 1000).toISOString(),
      to: new Date(last.openUtc * 1000).toISOString(),
      duplicatesRemoved: 0,
      notes: ['Closed demo bars. Volume counts ticks. Gaps are unverified.'],
      gaps: gaps(rows, tf).map((g) => ({
        after: (g.from - frameSeconds[tf]) * 1000,
        before: g.until * 1000,
        missing: (g.until - g.from) / frameSeconds[tf],
        expected: false,
      })),
    };
    const analysis =
      rows.length < 50
        ? null
        : await new TechnicalAnalysisService().analyze(
            series.instrument,
            timeframe,
            series.candles.map((c) => ({
              timestamp: c.time,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume ?? undefined,
            })),
          );
    // Reject a concurrent disconnect, rotation or correction instead of serving a mixed snapshot.
    const current = await devices.read(owner, id);
    if (
      current.state !== 'connected' ||
      current.symbol !== symbol ||
      current.history[tf]?.revision !== checkpoint.revision
    )
      throw unavailable();
    const datasetId = createHash('sha256')
      .update(
        JSON.stringify([
          'mt5',
          owner,
          id,
          symbol,
          tf,
          checkpoint.basis,
          limit,
          checkpoint.revision,
          rows.map((r) => [r.openUtc, r.revision]),
        ]),
      )
      .digest('hex');
    return {
      datasetId,
      setups:
        tf === 'M5'
          ? scan(series.candles.map((c) => ({ ...c, time: c.time / 1000 })))
              .filter((s) => s.reason === 'setup' && s.kind !== 'breakout20')
              .reverse()
              .map((s) => ({ ...s, id: alertId(owner, id, s) }))
          : [],
      symbol,
      basis: last.basis,
      digits: last.digits,
      revision: checkpoint.revision,
      series,
      analysis,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unavailable();
  }
}
