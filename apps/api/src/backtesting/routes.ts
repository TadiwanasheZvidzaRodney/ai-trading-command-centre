import type { MarketDataService } from '@atc/market-data';
import {
  backtestRequestSchema,
  TIMEFRAME_MS,
  type BacktestConfig,
  type CandleSeries,
} from '@atc/shared';
import type { BacktestRun, BacktestStrategy } from '@atc/backtesting';
import {
  BACKTEST_ENGINE_VERSION,
  BUILT_IN_STRATEGIES,
  getStrategy,
  runBacktest,
} from '@atc/backtesting';
import type { Db, Document } from 'mongodb';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { AppError } from '../errors.js';

export interface BacktestRouteOptions {
  db: Db;
  marketData: MarketDataService;
}

interface StoredBacktest extends BacktestRun {
  runId: string;
  dataProvenance: BacktestDataProvenance;
}

interface BacktestDataProvenance {
  provider: CandleSeries['provider'];
  requestedRange: { from: string; to: string };
  sourceRange: { from: string; to: string };
  selectedRange: { from: string | null; to: string | null };
  assessedAt: string;
  quality: CandleSeries['quality'];
  proxy: boolean;
  proxyFor?: CandleSeries['proxyFor'];
  gaps: CandleSeries['gaps'];
  completeness: {
    totalCandles: number;
    completeCandles: number;
    incompleteCandles: number;
    unspecifiedCandles: number;
    /** Overlaps provider completeness counts; includes future-dated candles. */
    inProgressCandles: number;
  };
}

const nowIso = (): string => new Date().toISOString();

function candleLimit(from: string, to: string, timeframe: keyof typeof TIMEFRAME_MS): number {
  const span = Math.max(0, Date.parse(to) - Date.parse(from));
  const bars = Math.ceil(span / TIMEFRAME_MS[timeframe]);
  // Leave room for indicator warm-up and provider limits.
  return Math.min(5000, Math.max(300, bars + 260));
}

function configFromRequest(input: {
  instrument: BacktestConfig['instrument'];
  timeframe: BacktestConfig['timeframe'];
  from: string;
  to: string;
  strategyId: string;
  initialEquity: number;
  riskPerTradePct: number;
  spreadPips: number;
  commissionPerLot: number;
  slippagePips: number;
  maxHoldBars: number;
}): BacktestConfig {
  return {
    instrument: input.instrument,
    timeframe: input.timeframe,
    from: input.from,
    to: input.to,
    strategyId: input.strategyId,
    initialEquity: input.initialEquity,
    riskPerTradePct: input.riskPerTradePct,
    spreadPips: input.spreadPips,
    commissionPerLot: input.commissionPerLot,
    slippagePips: input.slippagePips,
    maxHoldBars: input.maxHoldBars,
  };
}

function provenanceFor(
  series: CandleSeries,
  input: BacktestConfig,
  assessedAt: number,
): BacktestDataProvenance {
  const from = Date.parse(input.from);
  const to = Date.parse(input.to);
  const seen = new Set<number>();
  // Match the engine's inclusive range, finite OHLC and first-duplicate selection.
  const candles = series.candles.filter((candle) => {
    if (
      !Number.isFinite(candle.time) ||
      !Number.isFinite(candle.open) ||
      !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.close) ||
      candle.time < from ||
      candle.time > to ||
      seen.has(candle.time)
    ) {
      return false;
    }
    seen.add(candle.time);
    return true;
  });
  candles.sort((a, b) => a.time - b.time);
  const first = candles[0];
  const last = candles.at(-1);
  const completeCandles = candles.filter((candle) => candle.complete === true).length;
  const incompleteCandles = candles.filter((candle) => candle.complete === false).length;
  const inProgressCandles = candles.filter(
    (candle) => candle.time + TIMEFRAME_MS[input.timeframe] > assessedAt,
  ).length;

  return {
    provider: series.provider,
    requestedRange: { from: input.from, to: input.to },
    sourceRange: { from: series.from, to: series.to },
    selectedRange: {
      from: first ? new Date(first.time).toISOString() : null,
      to: last ? new Date(last.time).toISOString() : null,
    },
    assessedAt: new Date(assessedAt).toISOString(),
    quality: series.quality,
    proxy: series.proxy,
    ...(series.proxyFor ? { proxyFor: series.proxyFor } : {}),
    gaps: series.gaps,
    completeness: {
      totalCandles: candles.length,
      completeCandles,
      incompleteCandles,
      unspecifiedCandles: candles.length - completeCandles - incompleteCandles,
      inProgressCandles,
    },
  };
}

function assessData(
  series: CandleSeries,
  provenance: BacktestDataProvenance,
): { warnings: string[]; unsuitable: boolean } {
  const warnings = [...series.notes];
  let unsuitable = false;
  const flagUnsuitable = (warning: string): void => {
    unsuitable = true;
    warnings.push(warning);
  };
  if (
    series.proxy ||
    series.proxyFor ||
    series.quality === 'proxy' ||
    series.provider.quality === 'proxy'
  ) {
    flagUnsuitable(
      'Backtest uses proxy candle data; results may not represent the requested instrument.',
    );
  }
  if (
    series.quality === 'delayed' ||
    series.provider.quality === 'delayed' ||
    (series.provider.delaySeconds ?? 0) > 0
  ) {
    flagUnsuitable(
      'Backtest uses delayed candle data; verify the source timing before relying on results.',
    );
  }
  const requestedFrom = Date.parse(provenance.requestedRange.from);
  const requestedTo = Date.parse(provenance.requestedRange.to);
  if (provenance.selectedRange.from === null || provenance.selectedRange.to === null) {
    flagUnsuitable('No candle history falls within the requested range.');
  } else {
    if (Date.parse(provenance.selectedRange.from) > requestedFrom) {
      flagUnsuitable('Candle history starts after the requested start date.');
    }
    if (Date.parse(provenance.selectedRange.to) < requestedTo) {
      flagUnsuitable('Candle history ends before the requested end date.');
    }
  }
  if (
    provenance.gaps.some(
      (gap) => !gap.expected && gap.after <= requestedTo && gap.before >= requestedFrom,
    )
  ) {
    flagUnsuitable('Backtest candle history contains unexpected candle data gaps.');
  }
  if (provenance.completeness.incompleteCandles > 0) {
    flagUnsuitable(
      `Backtest includes ${provenance.completeness.incompleteCandles} incomplete candle(s) in the requested range.`,
    );
  }
  if (provenance.completeness.inProgressCandles > 0) {
    flagUnsuitable(
      `Backtest includes ${provenance.completeness.inProgressCandles} candle(s) in the requested range that have not yet closed by the assessment time.`,
    );
  }
  if (provenance.completeness.unspecifiedCandles > 0) {
    warnings.push(
      `${provenance.completeness.unspecifiedCandles} candle(s) in the requested range have unspecified completeness; closed status is unknown.`,
    );
  }
  if (unsuitable) {
    warnings.push('Verdict is insufficient-evidence because the candle data is unsuitable.');
  }
  return { warnings: [...new Set(warnings)], unsuitable };
}

function legacyWarnings(doc: Document): unknown[] {
  return [
    ...(doc.engineVersion !== BACKTEST_ENGINE_VERSION
      ? [
          'This run uses an older backtest engine; rerun it before relying on split metrics or its verdict.',
        ]
      : []),
    ...(!doc.dataProvenance
      ? ['Candle data provenance is missing; rerun this backtest before relying on its verdict.']
      : []),
    ...(Array.isArray(doc.warnings) ? doc.warnings : []),
  ];
}

export async function registerBacktestRoutes(
  app: FastifyInstance,
  options: BacktestRouteOptions,
): Promise<void> {
  const { db, marketData } = options;
  const runs = db.collection('backtest_runs');

  app.get<{ Querystring: { limit?: string } }>('/api/v1/backtests', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const limit = Math.min(100, Math.max(1, Number(request.query.limit ?? 20) || 20));
    const docs = await runs.find({}).sort({ createdAt: -1 }).limit(limit).toArray();
    return {
      status: 'ok',
      data: {
        runs: docs.map((doc) => ({
          runId: doc.runId,
          id: doc.id,
          createdAt: doc.createdAt,
          inputHash: doc.inputHash,
          config: doc.config,
          strategy: doc.strategy,
          metrics: doc.metrics,
          verdict:
            doc.engineVersion === BACKTEST_ENGINE_VERSION && doc.dataProvenance
              ? doc.verdict
              : 'insufficient-evidence',
          candleCount: doc.candleCount,
          ...(doc.dataProvenance ? { dataProvenance: doc.dataProvenance } : {}),
          ...(!doc.dataProvenance ? { warnings: legacyWarnings(doc) } : {}),
        })),
        total: docs.length,
      },
      timestamp: nowIso(),
    };
  });

  app.get('/api/v1/backtests/strategies', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return {
      status: 'ok',
      data: {
        strategies: BUILT_IN_STRATEGIES.map((strategy) => ({
          id: strategy.id,
          name: strategy.name,
          description: strategy.description,
          warmupBars: strategy.warmupBars,
        })),
      },
      timestamp: nowIso(),
    };
  });

  app.get<{ Params: { id: string } }>('/api/v1/backtests/:id', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const doc =
      (await runs.findOne({ runId: request.params.id })) ??
      (await runs.findOne({ id: request.params.id }));
    if (!doc) throw new AppError(404, 'NOT_FOUND', 'Backtest run not found');
    const data =
      doc.engineVersion === BACKTEST_ENGINE_VERSION && doc.dataProvenance
        ? doc
        : {
            ...doc,
            verdict: 'insufficient-evidence',
            warnings: legacyWarnings(doc),
          };
    return { status: 'ok', data, timestamp: nowIso() };
  });

  app.post<{ Body: unknown }>('/api/v1/backtests', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const input = backtestRequestSchema.parse(request.body);
    const strategy: BacktestStrategy | undefined = getStrategy(input.strategyId);
    if (!strategy) {
      throw new AppError(
        400,
        'UNKNOWN_STRATEGY',
        `Unknown strategy '${input.strategyId}'. Use one of: ema-trend, rsi-reversion, breakout-20.`,
      );
    }

    const limit = candleLimit(input.from, input.to, input.timeframe);
    const batch = await marketData.getCandles(input.instrument, input.timeframe, limit);
    if (batch.series.candles.length === 0) {
      throw new AppError(
        503,
        'NO_CANDLE_DATA',
        'No candle history is available for the requested instrument and period.',
      );
    }

    const config = configFromRequest(input);
    const dataProvenance = provenanceFor(batch.series, config, Date.now());
    const dataAssessment = assessData(batch.series, dataProvenance);
    const result = runBacktest({
      candles: batch.series.candles,
      config,
      strategy,
    });

    const stored: StoredBacktest = {
      runId: `run_${randomUUID()}`,
      ...result,
      verdict: dataAssessment.unsuitable ? 'insufficient-evidence' : result.verdict,
      warnings: [...new Set([...result.warnings, ...dataAssessment.warnings])],
      dataProvenance,
    };
    await runs.insertOne(stored);

    app.log.info(
      {
        runId: stored.runId,
        strategy: strategy.id,
        instrument: input.instrument,
        trades: stored.metrics.trades,
        verdict: stored.verdict,
      },
      'Backtest run stored',
    );

    reply.code(201);
    return { status: 'ok', data: stored, timestamp: nowIso() };
  });
}
