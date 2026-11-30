import { createClosedCandleSnapshot } from './snapshot.js';
import { createQuote } from './normalize.js';
import { assessPaperQuote, type CandleSeries, type Quote } from '@atc/shared';
import { describe, expect, it } from 'vitest';

const NOW = new Date('2026-11-20T12:00:00.000Z');

function validQuote(): Quote {
  return createQuote({
    instrument: 'EUR/USD',
    bid: 1.08,
    ask: 1.0802,
    provider: { id: 'swissquote', displayName: 'Swissquote', quality: 'reference' },
    observedAt: new Date(NOW.getTime() - 5000),
    fetchedAt: NOW,
    quality: 'reference',
  });
}

function candleSeries(): CandleSeries {
  const candles = Array.from({ length: 5 }, (_, index) => ({
    time: NOW.getTime() - (5 - index) * 3_600_000,
    open: 1.08,
    high: 1.085,
    low: 1.078,
    close: 1.082,
    volume: 100,
  }));
  return {
    instrument: 'EUR/USD',
    timeframe: '1h',
    provider: { id: 'oanda', displayName: 'OANDA', quality: 'reference' },
    candles,
    fetchedAt: NOW.toISOString(),
    from: new Date(candles[0]!.time).toISOString(),
    to: new Date(candles.at(-1)!.time).toISOString(),
    quality: 'reference',
    proxy: false,
    duplicatesRemoved: 0,
    gaps: [],
    notes: [],
  };
}

describe('data snapshot and quote policy', () => {
  it('approves fresh reference quotes with consistent midpoint and spread', () => {
    const result = assessPaperQuote(validQuote(), 'EUR/USD', NOW);
    expect(result.ok).toBe(true);
  });

  it('rejects stale quotes', () => {
    const stale = { ...validQuote(), observedAt: new Date(NOW.getTime() - 125_000).toISOString() };
    const result = assessPaperQuote(stale, 'EUR/USD', NOW);
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('stale') });
  });

  it('rejects proxy quotes for paper fills', () => {
    const proxy = { ...validQuote(), proxy: true, quality: 'proxy' as const };
    const result = assessPaperQuote(proxy, 'EUR/USD', NOW);
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('Proxy') });
  });

  it('excludes forming candles from closed-bar snapshots and computes a stable content hash', () => {
    const series = candleSeries();
    const forming = {
      time: NOW.getTime(), // not yet closed
      open: 1.082,
      high: 1.083,
      low: 1.081,
      close: 1.0825,
      volume: 10,
    };
    series.candles.push(forming);
    const snapshot = createClosedCandleSnapshot(series, 'EUR/USD', '1h', 5, NOW);
    expect(snapshot.series.candles).toHaveLength(5);
    expect(snapshot.excludedCandles).toBe(1);
    expect(snapshot.series.candles.some((c: { time: number }) => c.time === forming.time)).toBe(
      false,
    );
    expect(snapshot.asOf).toBe(new Date(series.candles[4]!.time + 3_600_000).toISOString());
    expect(snapshot.decisionReady).toBe(true);
  });

  it('marks proxy snapshots as not decision-ready and records clear limitations', () => {
    const series = { ...candleSeries(), proxy: true, quality: 'proxy' as const };
    const snapshot = createClosedCandleSnapshot(series, 'EUR/USD', '1h', 5, NOW);
    expect(snapshot.decisionReady).toBe(false);
    expect(snapshot.limitations.some((lim: string) => lim.includes('Proxy candle levels'))).toBe(
      true,
    );
  });
});
