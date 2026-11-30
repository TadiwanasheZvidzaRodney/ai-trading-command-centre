import { createHash } from 'node:crypto';
import {
  TIMEFRAME_MS,
  candleSeriesSchema,
  type CandleSnapshot,
  type CandleSeries,
  type InstrumentSymbol,
  type Timeframe,
} from '@atc/shared';
import { detectGaps } from './normalize.js';
import { ProviderResponseError } from './errors.js';

export const CANDLE_SNAPSHOT_POLICY_VERSION = 1;

/** One content-addressed, closed-bar dataset for all derived analysis. */
export function createClosedCandleSnapshot(
  input: CandleSeries,
  instrument: InstrumentSymbol,
  timeframe: Timeframe,
  lookback: number,
  now: Date,
): CandleSnapshot {
  const parsed = candleSeriesSchema.safeParse(input);
  if (!parsed.success || input.instrument !== instrument || input.timeframe !== timeframe) {
    throw new ProviderResponseError(
      input.provider?.id ?? 'unknown',
      'Candle series metadata mismatch or invalid data',
    );
  }
  const series = parsed.data;
  const period = TIMEFRAME_MS[timeframe];
  if (Date.parse(series.fetchedAt) > now.getTime() + 5000) {
    throw new ProviderResponseError(series.provider.id, 'Candle retrieval time is in the future');
  }
  const byTime = new Map<number, (typeof series.candles)[number]>();
  for (const candle of series.candles) {
    if (
      candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close) ||
      candle.high < candle.low
    ) {
      throw new ProviderResponseError(series.provider.id, 'Invalid candle OHLC geometry');
    }
    if (byTime.has(candle.time)) {
      throw new ProviderResponseError(
        series.provider.id,
        'Duplicate timestamps in candle snapshot',
      );
    }
    byTime.set(candle.time, candle);
  }
  const closed = [...byTime.values()]
    .sort((a, b) => a.time - b.time)
    .filter((candle) => candle.complete !== false && candle.time + period <= now.getTime());
  const candles = closed.slice(-lookback);
  const first = candles[0];
  const last = candles.at(-1);
  if (!first || !last)
    throw new ProviderResponseError(series.provider.id, 'No closed candles available');
  const asOf = new Date(last.time + period).toISOString();
  const stale = now.getTime() - Date.parse(asOf) > period * 2;
  const gaps = detectGaps(candles, period);
  const limitations = [...series.notes];
  if (series.proxy || series.quality === 'proxy' || series.provider.quality === 'proxy') {
    limitations.push(
      'Proxy candle levels are not comparable to direct spot quotes and cannot price execution.',
    );
  }
  if (stale)
    limitations.push('Closed candle history is stale (more than two timeframe periods behind).');
  if (gaps.some((gap) => !gap.expected))
    limitations.push('Unexpected gaps in the selected candle history.');
  if (candles.length < lookback)
    limitations.push(`Requested ${lookback} closed candles; only ${candles.length} available.`);
  const selected: CandleSeries = {
    ...series,
    candles,
    from: new Date(first.time).toISOString(),
    to: new Date(last.time).toISOString(),
    gaps,
  };
  const inputHash = createHash('sha256')
    .update(
      JSON.stringify({
        policyVersion: CANDLE_SNAPSHOT_POLICY_VERSION,
        instrument,
        timeframe,
        lookback,
        provider: series.provider,
        quality: series.quality,
        proxy: series.proxy,
        proxyFor: series.proxyFor,
        candles,
      }),
    )
    .digest('hex');
  return {
    id: `snapshot_${inputHash}`,
    inputHash,
    policyVersion: CANDLE_SNAPSHOT_POLICY_VERSION,
    capturedAt: now.toISOString(),
    requestedLookback: lookback,
    series: selected,
    asOf,
    stale,
    decisionReady:
      !stale &&
      !series.proxy &&
      series.quality !== 'proxy' &&
      series.provider.quality !== 'proxy' &&
      series.quality !== 'delayed' &&
      series.provider.quality !== 'delayed' &&
      !gaps.some((gap) => !gap.expected),
    excludedCandles: series.candles.length - closed.length,
    limitations: [...new Set(limitations)],
  };
}
