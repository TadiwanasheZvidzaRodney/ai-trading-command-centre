import type {
  Candle,
  CandleSeries,
  CandleSnapshot,
  InstrumentSymbol,
  Timeframe,
} from '@atc/shared';
import { describe, expect, it } from 'vitest';
import type { CopilotAnalysisDocument } from './store.js';
import { evaluateHistoricalScenarios } from './evaluation.js';

const START = Date.UTC(2026, 1, 1);
const HOUR = 60 * 60 * 1000;
const instrument: InstrumentSymbol = 'EUR/USD';
const timeframe: Timeframe = '1h';

function candle(index: number, close: number, complete = true): Candle {
  return {
    time: START + index * HOUR,
    open: close - 0.0001,
    high: close + 0.0002,
    low: close - 0.0002,
    close,
    volume: null,
    complete,
  };
}

function storedScenario(
  direction: 'bullish' | 'bearish' | 'neutral' = 'bullish',
  options: {
    id?: string;
    generatedAt?: number;
    createdAt?: number;
    sourceQuality?: CandleSeries['quality'];
    sourceProxy?: boolean;
    sourceGaps?: CandleSeries['gaps'];
    sourceStale?: boolean;
    missingSnapshot?: boolean;
    sourceBarIndex?: number;
  } = {},
): CopilotAnalysisDocument {
  const sourceBar = candle(options.sourceBarIndex ?? 0, 1.1);
  const asOf = sourceBar.time + HOUR;
  const generatedAt = options.generatedAt ?? asOf + 1_000;
  const createdAt = options.createdAt ?? asOf + 2_000;
  const snapshot: CandleSnapshot = {
    id: `snapshot-${options.id ?? 'one'}`,
    inputHash: `hash-${options.id ?? 'one'}`,
    policyVersion: 1,
    capturedAt: new Date(asOf).toISOString(),
    requestedLookback: 1,
    series: {
      instrument,
      timeframe,
      provider: {
        id: 'direct-feed',
        displayName: 'Direct feed',
        quality: options.sourceQuality ?? 'live',
      },
      candles: [sourceBar],
      fetchedAt: new Date(asOf).toISOString(),
      from: new Date(sourceBar.time).toISOString(),
      to: new Date(sourceBar.time).toISOString(),
      quality: options.sourceQuality ?? 'live',
      proxy: options.sourceProxy ?? false,
      duplicatesRemoved: 0,
      gaps: options.sourceGaps ?? [],
      notes: [],
    },
    asOf: new Date(asOf).toISOString(),
    stale: options.sourceStale ?? false,
    decisionReady: true,
    excludedCandles: 0,
    limitations: [],
  };
  const evidenceSnapshot = {
    id: snapshot.id,
    input_hash: snapshot.inputHash,
    as_of: snapshot.asOf,
    provider: 'direct-feed',
    quality: options.sourceQuality ?? 'live',
    proxy: options.sourceProxy ?? false,
    closed_only: true as const,
    limitations: [],
  };

  return {
    id: options.id ?? 'scenario-one',
    instrument,
    timeframe,
    lookback: 1,
    modelPreference: 'auto',
    createdAt: new Date(createdAt),
    createdAtIso: new Date(createdAt).toISOString(),
    snapshot: options.missingSnapshot ? undefined : snapshot,
    report: {
      report: 'Stored Copilot report text is not parsed as a signal.',
      generated_at: new Date(generatedAt).toISOString(),
      evidence: {
        instrument,
        timeframe,
        latest_candle_time: new Date(sourceBar.time).toISOString(),
        snapshot: evidenceSnapshot,
        quote: {
          bid: 1.0999,
          ask: 1.1001,
          mid: 1.1,
          spread: 0.0002,
          fetched_at: new Date(generatedAt).toISOString(),
          observed_at: new Date(generatedAt).toISOString(),
          provider: 'quote-feed',
          quality: 'live',
          stale: false,
          proxy: false,
        },
        evidence_strength: {
          version: 1,
          level: 'low',
          direction,
          supporting: [],
          conflicting: [],
          limitations: [],
        },
      },
    } as unknown as CopilotAnalysisDocument['report'],
  };
}

function marketSeries(
  bars: Candle[] = [
    candle(0, 1.1),
    candle(1, 1.101),
    {
      ...candle(2, 1.102),
      open: 1.101,
      low: 1.1008,
    },
    candle(3, 1.103),
    candle(4, 1.104),
  ],
  overrides: Partial<CandleSeries> = {},
): CandleSeries {
  return {
    instrument,
    timeframe,
    provider: { id: 'direct-feed', displayName: 'Direct feed', quality: 'live' },
    candles: bars,
    fetchedAt: new Date(START + 5 * HOUR).toISOString(),
    from: new Date(START).toISOString(),
    to: new Date(START + 4 * HOUR).toISOString(),
    quality: 'live',
    proxy: false,
    duplicatesRemoved: 0,
    gaps: [],
    notes: [],
    ...overrides,
  };
}

const costs = { spreadPips: 1, slippagePips: 0.5, commissionPerLot: 3 };

describe('Copilot historical directional evaluation', () => {
  it('uses only stored directional evidence and the next fully closed bar after scenario availability', () => {
    const sample = storedScenario();
    const result = evaluateHistoricalScenarios({
      records: [sample],
      series: marketSeries(),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });
    expect(result.summary).toMatchObject({
      storedRecords: 1,
      directionalSignals: 1,
      evaluated: 1,
      failures: {},
      status: 'insufficient-evidence',
    });
    expect(result.signals[0]).toMatchObject({
      direction: 'bullish',
      signalAt: new Date(START + HOUR + 2_000).toISOString(),
      entryAt: new Date(START + 2 * HOUR).toISOString(),
      exitAt: new Date(START + 3 * HOUR).toISOString(),
      split: 'outOfSample',
      grossPnl: 100,
      costs: 26,
      netPnl: 74,
    });
    expect(result.summary.claims).toBe('descriptive-only');
    expect(result.summary.forecastCalibration).toBe('not-measured');
  });

  it('never promotes an analysis generated after an apparent outcome bar into that earlier signal', () => {
    const futureScenario = storedScenario('bullish', {
      generatedAt: START + 4 * HOUR + 30_000,
      createdAt: START + 4 * HOUR + 31_000,
      sourceBarIndex: 2,
    });
    const result = evaluateHistoricalScenarios({
      records: [futureScenario],
      series: marketSeries(),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });

    expect(result.signals).toHaveLength(0);
    expect(result.summary.failures).toEqual({ no_future_closed_bar: 1 });
    expect(result.summary.evaluated).toBe(0);
  });

  it.each([
    ['proxy', { sourceProxy: true }],
    ['delayed', { sourceQuality: 'delayed' as const }],
    ['stale', { sourceStale: true }],
    [
      'unexpected gap',
      { sourceGaps: [{ after: START, before: START + 2 * HOUR, missing: 1, expected: false }] },
    ],
    ['missing snapshot provenance', { missingSnapshot: true }],
  ])('does not score a %s scenario', (_label, options) => {
    const result = evaluateHistoricalScenarios({
      records: [storedScenario('bullish', options)],
      series: marketSeries(),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });
    expect(result.signals).toHaveLength(0);
    expect(result.summary.evaluated).toBe(0);
    expect(Object.values(result.summary.failures).reduce((sum, count) => sum + count, 0)).toBe(1);
  });

  it('flags a stored scenario whose quote or source candle became stale before persistence', () => {
    const result = evaluateHistoricalScenarios({
      records: [
        storedScenario('bullish', {
          createdAt: START + HOUR + 4 * 60_000,
        }),
      ],
      series: marketSeries(),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });

    expect(result.summary.failures).toEqual({ stale_or_delayed_scenario: 1 });
    expect(result.signals).toHaveLength(0);
  });

  it('rejects proxy, delayed, gapped, future-dated, and stale evaluation market data', () => {
    const invalidSeries = [
      { proxy: true },
      { quality: 'delayed' as const },
      { provider: { id: 'delayed', displayName: 'Delayed', quality: 'delayed' as const } },
      { gaps: [{ after: START + HOUR, before: START + 3 * HOUR, missing: 1, expected: false }] },
      { fetchedAt: new Date(START + 7 * HOUR).toISOString() },
    ];
    for (const overrides of invalidSeries) {
      const result = evaluateHistoricalScenarios({
        records: [storedScenario()],
        series: marketSeries(undefined, overrides),
        instrument,
        timeframe,
        costs,
        assessedAt: new Date(START + 5 * HOUR),
      });
      expect(result.signals).toHaveLength(0);
      expect(result.summary.evaluated).toBe(0);
    }

    const stale = evaluateHistoricalScenarios({
      records: [storedScenario()],
      series: marketSeries(undefined, { fetchedAt: new Date(START).toISOString() }),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 10 * HOUR),
    });
    expect(stale.signals).toHaveLength(0);
    expect(stale.summary.failures).toEqual({ stale_market_data: 1 });
  });

  it('excludes incomplete and unspecified outcome candles and reports sparse coverage', () => {
    const result = evaluateHistoricalScenarios({
      records: [storedScenario()],
      series: marketSeries([candle(0, 1.1), candle(1, 1.101), candle(2, 1.102, false)]),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });
    expect(result.signals).toHaveLength(0);
    expect(result.summary.failures).toEqual({ incomplete_outcome_candle: 1 });
    expect(result.summary.coverage).toBe('sparse');
  });

  it('flags missing candle-completeness provenance instead of assuming a closed outcome', () => {
    const outcomeBar = candle(2, 1.102);
    delete outcomeBar.complete;
    const result = evaluateHistoricalScenarios({
      records: [storedScenario()],
      series: marketSeries([candle(0, 1.1), candle(1, 1.101), outcomeBar]),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });

    expect(result.summary.failures).toEqual({ missing_outcome_completeness: 1 });
    expect(result.signals).toHaveLength(0);
  });

  it('counts legacy records with no structured directional evidence as failures', () => {
    const legacy = storedScenario();
    legacy.report.evidence = undefined as never;
    const result = evaluateHistoricalScenarios({
      records: [legacy],
      series: marketSeries(),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });

    expect(result.summary).toMatchObject({
      storedRecords: 1,
      directionalSignals: 0,
      nonDirectionalRecords: 0,
      failures: { missing_direction: 1 },
    });
  });

  it('does not bridge a missing outcome interval without a provider-declared expected closure', () => {
    const result = evaluateHistoricalScenarios({
      records: [storedScenario()],
      series: marketSeries([candle(0, 1.1), candle(1, 1.101), candle(4, 1.104)]),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 6 * HOUR),
    });
    expect(result.summary.failures).toEqual({ market_data_gap: 1 });
    expect(result.signals).toHaveLength(0);
  });

  it('deduplicates multiple reports based on the same captured snapshot and keeps neutral directions out of samples', () => {
    const first = storedScenario('bullish', { id: 'first' });
    const duplicate = storedScenario('bearish', { id: 'duplicate' });
    duplicate.snapshot!.id = first.snapshot!.id;
    duplicate.snapshot!.inputHash = first.snapshot!.inputHash;
    duplicate.report.evidence!.snapshot!.id = first.snapshot!.id;
    duplicate.report.evidence!.snapshot!.input_hash = first.snapshot!.inputHash;

    const result = evaluateHistoricalScenarios({
      records: [first, duplicate, storedScenario('neutral', { id: 'neutral' })],
      series: marketSeries(),
      instrument,
      timeframe,
      costs,
      assessedAt: new Date(START + 5 * HOUR),
    });
    expect(result.summary.storedRecords).toBe(3);
    expect(result.summary.directionalSignals).toBe(2);
    expect(result.summary.failures).toEqual({ duplicate_snapshot: 1 });
    expect(result.signals).toHaveLength(1);
  });
});
