import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { CandleSnapshot } from '@atc/shared';
import { loadReportSnapshot, verifyReportSnapshot } from './snapshotIdentity';
import { requestCopilotResearch } from './copilotResearch';
import { api } from './api';

vi.mock('./api', () => ({ api: { post: vi.fn(), get: vi.fn() } }));

const series: CandleSnapshot['series'] = {
  instrument: 'EUR/USD', timeframe: '1h',
  provider: { id: 'fixture', displayName: 'Fixture', quality: 'live' },
  quality: 'live', proxy: false, fetchedAt: '2026-11-20T12:00:00.000Z',
  from: '2026-11-20T10:00:00.000Z', to: '2026-11-20T10:00:00.000Z',
  candles: [{ time: Date.parse('2026-11-20T10:00:00.000Z'), open: 1, high: 2, low: 1, close: 2, volume: null }],
  duplicatesRemoved: 0, gaps: [], notes: [],
};
const hash = createHash('sha256').update(JSON.stringify({
  policyVersion: 1, instrument: series.instrument, timeframe: series.timeframe,
  lookback: 100, provider: series.provider, quality: series.quality,
  proxy: series.proxy, proxyFor: series.proxyFor, candles: series.candles,
})).digest('hex');
const snapshot: CandleSnapshot = {
  id: `snapshot_${hash}`, inputHash: hash, policyVersion: 1, requestedLookback: 100,
  capturedAt: '2026-11-20T12:00:00.000Z', asOf: '2026-11-20T11:00:00.000Z',
  series, stale: false, decisionReady: true, excludedCandles: 0, limitations: [],
};
const evidence = {
  instrument: 'EUR/USD', timeframe: '1h', lookback: 100, candle_count: 1,
  latest_candle_time: '2026-11-20T10:00:00.000Z',
  snapshot: { id: snapshot.id, input_hash: hash, as_of: snapshot.asOf,
    provider: 'fixture', quality: 'live', proxy: false, closed_only: true as const, limitations: [] },
};

describe('report snapshot identity', () => {
  it('accepts the exact content-addressed closed candles', async () => {
    expect(await verifyReportSnapshot(evidence, snapshot)).toBe(true);
  });
  it('rejects changed candles even if the response claims the original identity', async () => {
    expect(await verifyReportSnapshot(evidence, { ...snapshot, series: {
      ...series, candles: [{ ...series.candles[0]!, close: 1.5 }],
    } })).toBe(false);
  });
  it('rejects candle times that the chart library would truncate', async () => {
    const subsecond = { ...series.candles[0]!, time: series.candles[0]!.time + 1 };
    const alteredSeries = { ...series, candles: [subsecond] };
    const alteredHash = createHash('sha256').update(JSON.stringify({
      policyVersion: 1, instrument: series.instrument, timeframe: series.timeframe,
      lookback: 100, provider: series.provider, quality: series.quality,
      proxy: series.proxy, proxyFor: series.proxyFor, candles: alteredSeries.candles,
    })).digest('hex');
    const asOf = new Date(subsecond.time + 3_600_000).toISOString();
    expect(await verifyReportSnapshot({
      ...evidence, latest_candle_time: new Date(subsecond.time).toISOString(),
      snapshot: { ...evidence.snapshot, id: `snapshot_${alteredHash}`, input_hash: alteredHash, as_of: asOf },
    }, { ...snapshot, id: `snapshot_${alteredHash}`, inputHash: alteredHash, asOf, series: alteredSeries })).toBe(false);
  });
  it('rejects mismatched report identity, unavailable identity and unsafe snapshots', async () => {
    expect(await verifyReportSnapshot({ ...evidence, snapshot: { ...evidence.snapshot, id: 'other' } }, snapshot)).toBe(false);
    expect(await verifyReportSnapshot({ ...evidence, snapshot: undefined }, snapshot)).toBe(false);
    expect(await verifyReportSnapshot(evidence, { ...snapshot, stale: true })).toBe(false);
    expect(await verifyReportSnapshot(evidence, { ...snapshot, decisionReady: false })).toBe(false);
    expect(await verifyReportSnapshot(evidence, { ...snapshot, series: {
      ...series, gaps: [{ after: 1, before: 2, missing: 1, expected: false }],
    } })).toBe(false);
  });
  it('fails visibly on missing or mismatched data and recovers on an exact match', async () => {
    expect(await loadReportSnapshot(evidence, undefined)).toMatchObject({ snapshot: null, error: expect.stringMatching(/snapshot.*not included/i) });
    expect(await loadReportSnapshot(evidence, { ...snapshot, inputHash: 'wrong' })).toMatchObject({ snapshot: null, error: expect.stringMatching(/mismatch/i) });
    expect(await loadReportSnapshot(evidence, snapshot)).toEqual({ snapshot, error: null });
  });
  it('requires report identity even when candles are included', async () => {
    expect(await loadReportSnapshot({ ...evidence, snapshot: undefined }, snapshot)).toMatchObject({ snapshot: null, error: expect.stringMatching(/no snapshot identity/i) });
  });
  it('uses only the snapshot returned by analyze and never fetches a replacement', async () => {
    const request = { instrument: 'EUR/USD' as const, timeframe: '1h' as const, lookback: 100 };
    vi.mocked(api.post).mockReset();
    vi.mocked(api.get).mockReset();
    vi.mocked(api.post)
      .mockResolvedValueOnce({ evidence, candle_snapshot: snapshot })
      .mockResolvedValueOnce({ evidence })
      .mockResolvedValueOnce({ evidence, candle_snapshot: { ...snapshot, inputHash: 'different' } });

    expect(await requestCopilotResearch(request)).toMatchObject({ snapshot, snapshotError: null });
    expect(await requestCopilotResearch(request)).toMatchObject({ snapshot: null, snapshotError: expect.stringMatching(/not included/i) });
    expect(await requestCopilotResearch(request)).toMatchObject({ snapshot: null, snapshotError: expect.stringMatching(/mismatch/i) });
    expect(api.post).toHaveBeenCalledTimes(3);
    expect(api.post).toHaveBeenCalledWith('/api/v1/copilot/analyze', request);
    expect(api.get).not.toHaveBeenCalled();
  });
});
