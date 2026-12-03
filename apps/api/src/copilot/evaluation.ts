import {
  INSTRUMENTS,
  PAPER_QUOTE_MAX_AGE_SECONDS,
  TIMEFRAME_MS,
  entryFillPrice,
  exitFillPrice,
  type Candle,
  type CandleSeries,
  type InstrumentSymbol,
  type OrderSide,
  type Timeframe,
} from '@atc/shared';
import type { CopilotAnalysisDocument } from './store.js';

export const MIN_OUT_OF_SAMPLE_SCENARIOS = 30;

const VALID_QUALITIES = ['live', 'reference', 'delayed', 'proxy'] as const;

export interface HistoricalEvaluationCosts {
  /** Assumed full bid/ask spread, in instrument pips. */
  spreadPips: number;
  /** Slippage assumption per fill, in instrument pips. */
  slippagePips: number;
  /** USD commission per standard lot per side. */
  commissionPerLot: number;
}

export type EvaluationSplit = 'development' | 'validation' | 'outOfSample';

export interface EvaluatedScenario {
  scenarioId: string;
  direction: 'bullish' | 'bearish';
  split: EvaluationSplit;
  signalAt: string;
  entryAt: string;
  exitAt: string;
  entryPrice: number;
  exitPrice: number;
  grossPnl: number;
  costs: number;
  netPnl: number;
}

interface SplitSummary {
  scenarios: number;
  evaluated: number;
  wins: number;
  losses: number;
  breakeven: number;
  grossPnl: number;
  costs: number;
  netPnl: number;
}

export interface HistoricalEvaluationResult {
  method: 'stored-direction-one-closed-bar-v1';
  source: {
    provider: string | null;
    quality: string | null;
    fetchedAt: string | null;
  };
  assumptions: {
    holdingPeriodBars: 1;
    positionSizeLots: 1;
    spreadPips: number;
    slippagePipsPerFill: number;
    commissionPerLotPerSideUsd: number;
    splitOrder: ['development', 'validation', 'outOfSample'];
  };
  summary: {
    status: 'no-scenarios' | 'insufficient-evidence' | 'descriptive-only';
    claims: 'descriptive-only';
    forecastCalibration: 'not-measured';
    storedRecords: number;
    directionalSignals: number;
    nonDirectionalRecords: number;
    coveragePopulation: number;
    evaluated: number;
    failures: Record<string, number>;
    coverage: 'none' | 'sparse' | 'partial' | 'adequate';
    splits: Record<EvaluationSplit, SplitSummary>;
    minimumOutOfSampleSamples: number;
    warning: string;
  };
  signals: EvaluatedScenario[];
}

interface EvaluationInput {
  records: readonly CopilotAnalysisDocument[];
  series: CandleSeries | null;
  instrument: InstrumentSymbol;
  timeframe: Timeframe;
  costs: HistoricalEvaluationCosts;
  assessedAt: Date;
}

interface ParsedRecord {
  record: CopilotAnalysisDocument;
  direction: 'bullish' | 'bearish' | null;
  neutral: boolean;
  availableAt: number | null;
  sourceCandleTime: number | null;
  snapshotHash: string | null;
  failure?: string;
  split?: EvaluationSplit;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function validTime(value: unknown): number | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseRecord(
  record: CopilotAnalysisDocument,
  instrument: InstrumentSymbol,
  timeframe: Timeframe,
  now: number,
): ParsedRecord {
  const report = object(record.report);
  const evidence = object(report?.evidence);
  const strength = object(evidence?.evidence_strength);
  const direction = strength?.direction;
  const scenarioDirection = direction === 'bullish' || direction === 'bearish' ? direction : null;
  const parsed: ParsedRecord = {
    record,
    direction: scenarioDirection,
    neutral: direction === 'neutral',
    availableAt: null,
    sourceCandleTime: null,
    snapshotHash: null,
  };
  if (!scenarioDirection) {
    if (direction !== 'neutral') parsed.failure = 'missing_direction';
    return parsed;
  }
  if (record.instrument !== instrument || record.timeframe !== timeframe) {
    parsed.failure = 'instrument_or_timeframe_mismatch';
    return parsed;
  }

  const generatedAt = validTime(report?.generated_at);
  const createdAt = record.createdAt instanceof Date ? record.createdAt.getTime() : Number.NaN;
  const latestCandleTime = validTime(evidence?.latest_candle_time);
  if (generatedAt !== null && Number.isFinite(createdAt)) {
    parsed.availableAt = Math.max(generatedAt, createdAt);
  }
  const snapshot = object(record.snapshot);
  const sourceSeries = object(snapshot?.series);
  const sourceCandles = Array.isArray(sourceSeries?.candles)
    ? (sourceSeries.candles as Candle[])
    : [];
  const sourceLast = sourceCandles.at(-1);
  const sourceAsOf = validTime(snapshot?.asOf);
  const embeddedSnapshot = object(evidence?.snapshot);
  const quote = object(evidence?.quote);
  const quoteObservedAt = validTime(quote?.observed_at);
  const quoteFetchedAt = validTime(quote?.fetched_at);
  const snapshotProvider = object(sourceSeries?.provider);

  if (
    generatedAt === null ||
    !Number.isFinite(createdAt) ||
    latestCandleTime === null ||
    !snapshot ||
    !sourceSeries ||
    !sourceLast ||
    sourceAsOf === null ||
    !embeddedSnapshot ||
    !quote ||
    quoteObservedAt === null ||
    quoteFetchedAt === null ||
    typeof quote.provider !== 'string' ||
    quote.provider.length === 0 ||
    !VALID_QUALITIES.includes(quote.quality as (typeof VALID_QUALITIES)[number]) ||
    typeof quote.proxy !== 'boolean' ||
    typeof quote.stale !== 'boolean' ||
    typeof snapshotProvider?.id !== 'string' ||
    !VALID_QUALITIES.includes(snapshotProvider.quality as (typeof VALID_QUALITIES)[number]) ||
    typeof sourceSeries.provider !== 'object' ||
    typeof sourceSeries.proxy !== 'boolean' ||
    !VALID_QUALITIES.includes(sourceSeries.quality as (typeof VALID_QUALITIES)[number]) ||
    !Array.isArray(sourceSeries.gaps) ||
    typeof snapshot.stale !== 'boolean' ||
    typeof snapshot.decisionReady !== 'boolean' ||
    typeof snapshot.id !== 'string' ||
    typeof embeddedSnapshot?.id !== 'string' ||
    typeof embeddedSnapshot?.input_hash !== 'string' ||
    validTime(snapshot.capturedAt) === null ||
    validTime(sourceSeries.fetchedAt) === null ||
    validTime(sourceSeries.from) === null ||
    validTime(sourceSeries.to) === null
  ) {
    parsed.failure = 'missing_provenance';
    return parsed;
  }

  const sourceProvider = snapshotProvider.id;
  const sourceQuality = sourceSeries.quality;
  const expectedSourceTime = sourceLast.time;
  if (
    typeof sourceLast.time !== 'number' ||
    latestCandleTime !== expectedSourceTime ||
    evidence?.instrument !== instrument ||
    evidence?.timeframe !== timeframe ||
    sourceSeries.instrument !== instrument ||
    sourceSeries.timeframe !== timeframe ||
    embeddedSnapshot.id !== snapshot.id ||
    embeddedSnapshot.input_hash !== snapshot.inputHash ||
    embeddedSnapshot.as_of !== snapshot.asOf ||
    embeddedSnapshot.provider !== sourceProvider ||
    embeddedSnapshot.quality !== sourceQuality ||
    embeddedSnapshot.proxy !== sourceSeries.proxy ||
    embeddedSnapshot.closed_only !== true ||
    snapshotProvider.id.length === 0 ||
    typeof snapshot.inputHash !== 'string' ||
    snapshot.inputHash.length === 0
  ) {
    parsed.failure = 'missing_provenance';
    return parsed;
  }

  if (
    snapshot.stale === true ||
    quote.stale === true ||
    createdAt - quoteObservedAt > PAPER_QUOTE_MAX_AGE_SECONDS * 1_000 ||
    createdAt - sourceAsOf > TIMEFRAME_MS[timeframe] * 2 ||
    sourceSeries.quality === 'delayed' ||
    snapshotProvider.quality === 'delayed' ||
    quote.quality === 'delayed' ||
    (typeof snapshotProvider.delaySeconds === 'number' && snapshotProvider.delaySeconds > 0)
  ) {
    parsed.failure = 'stale_or_delayed_scenario';
    return parsed;
  }
  if (
    snapshot.decisionReady !== true ||
    sourceSeries.proxy === true ||
    sourceSeries.proxyFor !== undefined ||
    sourceSeries.quality === 'proxy' ||
    snapshotProvider.quality === 'proxy' ||
    quote.proxy === true ||
    quote.quality === 'proxy'
  ) {
    parsed.failure = 'unsuitable_scenario_source';
    return parsed;
  }
  if (
    quoteObservedAt > generatedAt + 5_000 ||
    quoteFetchedAt > generatedAt + 5_000 ||
    validTime(snapshot.capturedAt)! > generatedAt + 5_000 ||
    validTime(sourceSeries.fetchedAt)! > generatedAt + 5_000 ||
    generatedAt > now ||
    createdAt > now
  ) {
    parsed.failure = 'future_scenario';
    return parsed;
  }
  if (
    sourceAsOf < expectedSourceTime + TIMEFRAME_MS[timeframe] ||
    sourceAsOf > now ||
    sourceCandles.some(
      (candle) =>
        !Number.isFinite(candle.time) ||
        !Number.isFinite(candle.open) ||
        !Number.isFinite(candle.high) ||
        !Number.isFinite(candle.low) ||
        !Number.isFinite(candle.close) ||
        candle.complete === false ||
        candle.time + TIMEFRAME_MS[timeframe] > sourceAsOf,
    )
  ) {
    parsed.failure = 'incomplete_scenario_snapshot';
    return parsed;
  }

  const sourceGaps = Array.isArray(sourceSeries.gaps) ? sourceSeries.gaps : [];
  if (sourceGaps.some((gap) => object(gap)?.expected === false)) {
    parsed.failure = 'gapped_scenario_source';
    return parsed;
  }

  parsed.availableAt = Math.max(generatedAt, createdAt, sourceAsOf);
  parsed.sourceCandleTime = expectedSourceTime;
  parsed.snapshotHash = snapshot.inputHash;
  return parsed;
}

function summarize(signals: readonly EvaluatedScenario[], scenarioCount: number): SplitSummary {
  const pnl = signals.map((signal) => signal.netPnl);
  return {
    scenarios: scenarioCount,
    evaluated: signals.length,
    wins: pnl.filter((value) => value > 0).length,
    losses: pnl.filter((value) => value < 0).length,
    breakeven: pnl.filter((value) => value === 0).length,
    grossPnl: roundMoney(signals.reduce((sum, signal) => sum + signal.grossPnl, 0)),
    costs: roundMoney(signals.reduce((sum, signal) => sum + signal.costs, 0)),
    netPnl: roundMoney(signals.reduce((sum, signal) => sum + signal.netPnl, 0)),
  };
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function splitFor(index: number, count: number): EvaluationSplit {
  const developmentEnd = Math.floor(count * 0.6);
  const validationEnd = Math.floor(count * 0.8);
  if (index < developmentEnd) return 'development';
  if (index < validationEnd) return 'validation';
  return 'outOfSample';
}

function increment(failures: Record<string, number>, reason: string): void {
  failures[reason] = (failures[reason] ?? 0) + 1;
}

function validateCosts(costs: HistoricalEvaluationCosts): void {
  for (const [name, value] of Object.entries(costs)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${name} must be a finite non-negative number`);
    }
  }
}

function marketDataFailure(
  series: CandleSeries,
  instrument: InstrumentSymbol,
  timeframe: Timeframe,
  assessedAt: number,
): string | null {
  const fetchedAt = Date.parse(series.fetchedAt);
  const sourceFrom = Date.parse(series.from);
  const sourceTo = Date.parse(series.to);
  const provider = series.provider;
  if (
    series.instrument !== instrument ||
    series.timeframe !== timeframe ||
    typeof provider?.id !== 'string' ||
    provider.id.length === 0 ||
    !Number.isFinite(fetchedAt) ||
    !Number.isFinite(sourceFrom) ||
    !Number.isFinite(sourceTo) ||
    sourceFrom > sourceTo ||
    !VALID_QUALITIES.includes(series.quality) ||
    !VALID_QUALITIES.includes(provider.quality) ||
    !Array.isArray(series.gaps)
  ) {
    return 'missing_market_provenance';
  }
  if (
    series.proxy ||
    series.proxyFor !== undefined ||
    series.quality === 'proxy' ||
    provider.quality === 'proxy'
  ) {
    return 'proxy_market_data';
  }
  if (
    series.quality === 'delayed' ||
    provider.quality === 'delayed' ||
    (provider.delaySeconds ?? 0) > 0
  ) {
    return 'delayed_market_data';
  }
  const freshnessWindow = Math.max(TIMEFRAME_MS[timeframe] * 3, 5 * 60_000);
  if (fetchedAt > assessedAt || assessedAt - fetchedAt > freshnessWindow) {
    return 'stale_market_data';
  }
  const seen = new Set<number>();
  for (const candle of series.candles) {
    if (
      !Number.isFinite(candle.time) ||
      !Number.isFinite(candle.open) ||
      !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.close) ||
      candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close) ||
      candle.high < candle.low
    ) {
      return 'invalid_market_candle';
    }
    if (seen.has(candle.time)) return 'duplicate_market_candle';
    seen.add(candle.time);
  }
  const firstCandle = Math.min(...seen);
  const lastCandle = Math.max(...seen);
  if (
    (seen.size > 0 && (sourceFrom > firstCandle || sourceTo < lastCandle)) ||
    series.candles.length === 0
  ) {
    return 'missing_market_coverage';
  }
  return null;
}

function findOutcomeBar(
  candles: readonly Candle[],
  signalAt: number,
  timeframe: Timeframe,
  assessedAt: number,
): { candle: Candle | null; failure?: string } {
  const candidate = candles.find((candle) => candle.time > signalAt);
  if (!candidate) return { candle: null, failure: 'no_future_closed_bar' };
  if (candidate.complete === false) {
    return { candle: null, failure: 'incomplete_outcome_candle' };
  }
  if (candidate.complete !== true) {
    return { candle: null, failure: 'missing_outcome_completeness' };
  }
  if (candidate.time + TIMEFRAME_MS[timeframe] > assessedAt) {
    return { candle: null, failure: 'incomplete_outcome_candle' };
  }
  return { candle: candidate };
}

export function evaluateHistoricalScenarios(input: EvaluationInput): HistoricalEvaluationResult {
  validateCosts(input.costs);
  const now = input.assessedAt.getTime();
  const failureCounts: Record<string, number> = {};
  const allParsed = input.records.map((record) =>
    parseRecord(record, input.instrument, input.timeframe, now),
  );
  const parsed = allParsed
    .filter((record) => record.direction !== null)
    .sort(
      (left, right) =>
        (left.availableAt ?? 0) - (right.availableAt ?? 0) ||
        left.record.id.localeCompare(right.record.id),
    );
  const directionalSignals = parsed.length;
  const nonDirectionalRecords = allParsed.filter((record) => record.neutral).length;
  const coveragePopulation = input.records.length - nonDirectionalRecords;
  for (const record of allParsed) {
    if (record.direction === null && record.failure) {
      increment(failureCounts, record.failure);
    }
  }
  const seenSnapshots = new Set<string>();

  parsed.forEach((record, index) => {
    record.split = splitFor(index, parsed.length);
  });

  const marketFailure = input.series
    ? marketDataFailure(input.series, input.instrument, input.timeframe, now)
    : 'missing_market_provenance';
  const orderedCandles = input.series
    ? [...input.series.candles].sort((a, b) => a.time - b.time)
    : [];
  const signals: EvaluatedScenario[] = [];
  const splitCounts: Record<EvaluationSplit, number> = {
    development: 0,
    validation: 0,
    outOfSample: 0,
  };

  for (const item of parsed) {
    const split = item.split!;
    const signalAt = item.availableAt ?? 0;
    let failure = item.failure ?? (item.availableAt === null ? 'missing_provenance' : undefined);
    splitCounts[split] += 1;
    if (!failure && item.snapshotHash) {
      if (seenSnapshots.has(item.snapshotHash)) failure = 'duplicate_snapshot';
      else seenSnapshots.add(item.snapshotHash);
    }
    if (!failure && marketFailure) failure = marketFailure;
    if (!failure) {
      const gap = input.series?.gaps.find(
        (candidate) =>
          candidate.expected === false &&
          candidate.after < signalAt + TIMEFRAME_MS[input.timeframe] &&
          candidate.before >= (item.sourceCandleTime ?? signalAt),
      );
      if (gap) failure = 'market_data_gap';
    }
    if (!failure) {
      const outcome = findOutcomeBar(orderedCandles, signalAt, input.timeframe, now);
      if (outcome.failure) failure = outcome.failure;
      else if (!outcome.candle) failure = 'no_future_closed_bar';
      else if (
        outcome.candle.time - signalAt > TIMEFRAME_MS[input.timeframe] * 1.5 &&
        !input.series?.gaps.some(
          (candidate) =>
            candidate.expected === true &&
            candidate.after < outcome.candle!.time &&
            candidate.before >= (item.sourceCandleTime ?? signalAt),
        )
      ) {
        failure = 'market_data_gap';
      } else {
        const side: OrderSide = item.direction === 'bullish' ? 'buy' : 'sell';
        const spec = INSTRUMENTS[input.instrument];
        const halfSpread = (input.costs.spreadPips * spec.pipSize) / 2;
        const entryBid = outcome.candle.open - halfSpread;
        const entryAsk = outcome.candle.open + halfSpread;
        const exitBid = outcome.candle.close - halfSpread;
        const exitAsk = outcome.candle.close + halfSpread;
        const entryPrice = entryFillPrice(
          side,
          entryBid,
          entryAsk,
          input.costs.slippagePips,
          input.instrument,
        );
        const exitPrice = exitFillPrice(
          side,
          exitBid,
          exitAsk,
          input.costs.slippagePips,
          input.instrument,
        );
        const directionSign = side === 'buy' ? 1 : -1;
        const grossPnl = roundMoney(
          (outcome.candle.close - outcome.candle.open) * directionSign * spec.contractSize,
        );
        const commission = roundMoney(input.costs.commissionPerLot * 2);
        const netPnl = roundMoney(
          (exitPrice - entryPrice) * directionSign * spec.contractSize - commission,
        );
        signals.push({
          scenarioId: item.record.id,
          direction: item.direction!,
          split,
          signalAt: new Date(signalAt).toISOString(),
          entryAt: new Date(outcome.candle.time).toISOString(),
          exitAt: new Date(outcome.candle.time + TIMEFRAME_MS[input.timeframe]).toISOString(),
          entryPrice,
          exitPrice,
          grossPnl,
          costs: roundMoney(grossPnl - netPnl),
          netPnl,
        });
      }
    }
    if (failure) increment(failureCounts, failure);
  }

  const bySplit = (name: EvaluationSplit): EvaluatedScenario[] =>
    signals.filter((signal) => signal.split === name);
  const outOfSample = bySplit('outOfSample');
  const coverageRatio = coveragePopulation === 0 ? 0 : signals.length / coveragePopulation;
  const coverage: HistoricalEvaluationResult['summary']['coverage'] =
    coveragePopulation === 0
      ? 'none'
      : signals.length === 0 || coverageRatio < 0.5
        ? 'sparse'
        : coverageRatio < 0.8
          ? 'partial'
          : 'adequate';
  const status =
    coveragePopulation === 0
      ? 'no-scenarios'
      : outOfSample.length < MIN_OUT_OF_SAMPLE_SCENARIOS || coverage !== 'adequate'
        ? 'insufficient-evidence'
        : 'descriptive-only';

  return {
    method: 'stored-direction-one-closed-bar-v1',
    source: {
      provider: input.series?.provider?.id ?? null,
      quality: input.series?.quality ?? null,
      fetchedAt: input.series?.fetchedAt ?? null,
    },
    assumptions: {
      holdingPeriodBars: 1,
      positionSizeLots: 1,
      spreadPips: input.costs.spreadPips,
      slippagePipsPerFill: input.costs.slippagePips,
      commissionPerLotPerSideUsd: input.costs.commissionPerLot,
      splitOrder: ['development', 'validation', 'outOfSample'],
    },
    summary: {
      status,
      claims: 'descriptive-only',
      forecastCalibration: 'not-measured',
      storedRecords: input.records.length,
      directionalSignals,
      nonDirectionalRecords,
      coveragePopulation,
      evaluated: signals.length,
      failures: failureCounts,
      coverage,
      splits: {
        development: summarize(bySplit('development'), splitCounts.development),
        validation: summarize(bySplit('validation'), splitCounts.validation),
        outOfSample: summarize(outOfSample, splitCounts.outOfSample),
      },
      minimumOutOfSampleSamples: MIN_OUT_OF_SAMPLE_SCENARIOS,
      warning:
        'This is a descriptive replay of stored evidence-strength directions, not a forecast calibration or a claim of historical or future profitability. Free-text AI scenarios, targets, and invalidation levels are not measured.',
    },
    signals,
  };
}
