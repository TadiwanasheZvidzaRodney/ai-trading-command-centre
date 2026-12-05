import {
  INSTRUMENTS,
  ACCOUNTING_VERSION,
  D,
  calculateClosedPnl,
  calculateFillCosts,
  calculateUnrealizedPnl,
  entryFillPrice,
  exitFillPrice,
  unitsFromLots,
  round,
  type BacktestConfig,
  type BacktestTrade,
  type Candle,
  type OrderSide,
} from '@atc/shared';
import { createHash } from 'node:crypto';
import { atrSeries, emaSeries, rollingHighest, rollingLowest, rsiSeries } from './indicators.js';
import { computeMetrics, equityCurveFromTrades } from './metrics.js';
import type {
  BacktestRun,
  BacktestSplitMetrics,
  BacktestVerdict,
  RunBacktestInput,
  StrategyContext,
  StrategySignal,
} from './types.js';

const MIN_OUT_OF_SAMPLE_TRADES = 10;
const WARMUP_BUFFER = 2;
export const BACKTEST_ENGINE_VERSION = 3;
export const BACKTEST_IMPLEMENTATION_UNVERIFIED =
  'Strategy implementation and dependency digest is unavailable; reproducibility is not verified.';

export function normalizeCandles(candles: readonly Candle[], config: BacktestConfig): Candle[] {
  const from = Date.parse(config.from);
  const to = Date.parse(config.to);
  const seen = new Set<number>();
  const cleaned: Candle[] = [];
  for (const candle of candles) {
    if (
      !Number.isFinite(candle.time) ||
      !Number.isFinite(candle.open) ||
      !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.close)
    ) {
      continue;
    }
    if (candle.time < from || candle.time > to || seen.has(candle.time)) continue;
    seen.add(candle.time);
    cleaned.push(candle);
  }
  cleaned.sort((a, b) => a.time - b.time);
  return cleaned;
}

function hashInputs(
  candles: readonly Candle[],
  config: BacktestConfig,
  strategy: RunBacktestInput['strategy'],
  assumptions: BacktestRun['assumptions'],
): string {
  const payload = {
    accountingVersion: ACCOUNTING_VERSION,
    backtestEngineVersion: BACKTEST_ENGINE_VERSION,
    strategyId: strategy.id,
    strategyImplementationVersion: strategy.implementationVersion,
    strategyWarmupBars: strategy.warmupBars,
    assumptions,
    config: {
      instrument: config.instrument,
      timeframe: config.timeframe,
      from: config.from,
      to: config.to,
      initialEquity: config.initialEquity,
      riskPerTradePct: config.riskPerTradePct,
      spreadPips: config.spreadPips,
      commissionPerLot: config.commissionPerLot,
      slippagePips: config.slippagePips,
      maxHoldBars: config.maxHoldBars,
      strategyId: config.strategyId,
    },
    candles: candles.map((candle) => [
      candle.time,
      candle.open,
      candle.high,
      candle.low,
      candle.close,
      candle.volume,
      candle.complete ?? null,
    ]),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

interface OpenPosition {
  side: OrderSide;
  entryTime: number;
  entryIndex: number;
  entryPrice: number;
  stop: number;
  target: number;
  lots: number;
  units: number;
  riskAmount: number;
  commissionEntry: number;
}

interface ExitResult {
  executablePrice: number;
  reason: 'stop' | 'target' | 'time';
}

function detectExit(
  position: OpenPosition,
  bar: Candle,
  barsHeld: number,
  maxHoldBars: number,
  halfSpread: number,
): ExitResult | null {
  const adjustment = position.side === 'buy' ? -halfSpread : halfSpread;
  const open = D(bar.open).plus(adjustment);
  const high = D(bar.high).plus(adjustment);
  const low = D(bar.low).plus(adjustment);
  if (position.side === 'buy') {
    // Stop is checked first: when both levels are touched inside one bar the
    // conservative assumption is a stop-out.
    if (low.lte(position.stop)) {
      return { executablePrice: Math.min(open.toNumber(), position.stop), reason: 'stop' };
    }
    if (high.gte(position.target)) {
      return { executablePrice: Math.max(open.toNumber(), position.target), reason: 'target' };
    }
  } else {
    if (high.gte(position.stop)) {
      return { executablePrice: Math.max(open.toNumber(), position.stop), reason: 'stop' };
    }
    if (low.lte(position.target)) {
      return { executablePrice: Math.min(open.toNumber(), position.target), reason: 'target' };
    }
  }
  if (barsHeld >= maxHoldBars) {
    return { executablePrice: D(bar.close).plus(adjustment).toNumber(), reason: 'time' };
  }
  return null;
}

/**
 * Event-driven backtester.
 *
 * Rules for avoiding look-ahead:
 * - A signal is evaluated on the close of bar `i` using only data at or before
 *   `i`.
 * - The resulting position is opened at the open of bar `i + 1`.
 * - Stop/target exits are evaluated on bars at or after the entry bar using
 *   that bar's high/low, with the stop assumed first when both are touched.
 */
export function runBacktest(input: RunBacktestInput): BacktestRun {
  const { config, strategy } = input;
  if (!strategy.implementationVersion?.trim()) {
    throw new Error('Strategy implementation version is required');
  }
  const now = input.now ?? (() => new Date());
  const candles = normalizeCandles(input.candles, config);
  const warnings: string[] = [BACKTEST_IMPLEMENTATION_UNVERIFIED];
  const reproducibility = { verified: false as const, reason: BACKTEST_IMPLEMENTATION_UNVERIFIED };

  const spec = INSTRUMENTS[config.instrument];
  const assumptions: BacktestRun['assumptions'] = {
    fillModel: 'next-bar-open-bid-ask-stop-first-gap-aware-v2',
    instrument: {
      contractSize: spec.contractSize,
      pipSize: spec.pipSize,
      pricePrecision: spec.pricePrecision,
      minLot: spec.minLot,
      maxLot: spec.maxLot,
      lotStep: spec.lotStep,
    },
  };
  const inputHash = hashInputs(candles, config, strategy, assumptions);
  const id = `bt_${inputHash.slice(0, 16)}`;

  const fromMs = Date.parse(config.from);
  const toMs = Date.parse(config.to);
  const splitBoundary = (fraction: number): string =>
    new Date(fromMs + (toMs - fromMs) * fraction).toISOString();
  const split = {
    development: { from: new Date(fromMs).toISOString(), to: splitBoundary(0.6) },
    validation: { from: splitBoundary(0.6), to: splitBoundary(0.8) },
    outOfSample: { from: splitBoundary(0.8), to: new Date(toMs).toISOString() },
  };

  const emptyRun = (): BacktestRun => {
    const metrics = computeMetrics([], config.initialEquity, [
      { time: fromMs, equity: config.initialEquity },
    ]);
    return {
      id,
      engineVersion: BACKTEST_ENGINE_VERSION,
      reproducibility,
      accountingVersion: ACCOUNTING_VERSION,
      inputHash,
      createdAt: now().toISOString(),
      config,
      metrics,
      trades: [],
      equityCurve: [{ time: fromMs, equity: config.initialEquity }],
      warnings,
      split,
      strategy: {
        id: strategy.id,
        name: strategy.name,
        implementationVersion: strategy.implementationVersion,
        warmupBars: strategy.warmupBars,
      },
      assumptions,
      candleCount: candles.length,
      splitMetrics: {
        development: metrics,
        validation: metrics,
        outOfSample: metrics,
      },
      verdict: 'insufficient-evidence',
    };
  };

  if (candles.length < strategy.warmupBars + WARMUP_BUFFER) {
    warnings.push(
      `Insufficient candle history: ${candles.length} bars, need at least ${
        strategy.warmupBars + WARMUP_BUFFER
      }.`,
    );
    return emptyRun();
  }

  const first = candles[0]!;
  const last = candles[candles.length - 1]!;
  if (first.time > fromMs) {
    warnings.push('Candle history starts after the requested start date.');
  }
  if (last.time < toMs) {
    warnings.push('Candle history ends before the requested end date.');
  }

  const ema9 = emaSeries(
    candles.map((candle) => candle.close),
    9,
  );
  const ema21 = emaSeries(
    candles.map((candle) => candle.close),
    21,
  );
  const rsi14 = rsiSeries(candles, 14);
  const atr14 = atrSeries(candles, 14);

  const snapshot = (index: number): StrategyContext => ({
    candles,
    index,
    ema9: orNull(ema9[index]),
    ema21: orNull(ema21[index]),
    ema9Prev: orNull(ema9[index - 1]),
    ema21Prev: orNull(ema21[index - 1]),
    rsi14: orNull(rsi14[index]),
    atr14: orNull(atr14[index]),
    highestHigh20: rollingHighest(candles, index, 20),
    lowestLow20: rollingLowest(candles, index, 20),
  });

  const halfSpread = D(config.spreadPips).times(spec.pipSize).div(2).toNumber();
  const costModel = {
    commissionPerLot: config.commissionPerLot,
    slippagePips: config.slippagePips,
  };
  const equityCurve: Array<{ time: number; equity: number }> = [];
  const trades: BacktestTrade[] = [];
  let balance = config.initialEquity;
  let position: OpenPosition | null = null;
  let pending: StrategySignal | null = null;
  let skippedForSize = 0;
  let skippedForGap = 0;

  const settle = (
    open: OpenPosition,
    executablePrice: number,
    time: number,
    reason: ExitResult['reason'],
  ): void => {
    const exitPrice = exitFillPrice(
      open.side,
      executablePrice,
      executablePrice,
      config.slippagePips,
      config.instrument,
    );
    const exitCosts = calculateFillCosts(config.instrument, open.units, costModel);
    const pnl = calculateClosedPnl({
      instrument: config.instrument,
      side: open.side,
      entryPrice: open.entryPrice,
      exitPrice,
      stopPrice: open.stop,
      quantityUnits: open.units,
      entryCosts: open.commissionEntry,
      exitCosts: exitCosts.commission,
      initialRiskAmount: open.riskAmount,
    });
    trades.push({
      id: `bt-trade-${trades.length + 1}`,
      side: open.side,
      entryTime: open.entryTime,
      exitTime: time,
      entryPrice: open.entryPrice,
      exitPrice,
      quantityLots: open.lots,
      pnl: pnl.netPnL,
      grossPnL: pnl.grossPnL,
      entryCommission: open.commissionEntry,
      exitCommission: exitCosts.commission,
      slippage: round(exitCosts.slippage * 2),
      accountingVersion: ACCOUNTING_VERSION,
      rMultiple: pnl.rMultiple,
      exitReason: reason,
      costs: pnl.costs,
    });
    // Entry commission was already debited on entry, not again at close.
    balance = round(balance + pnl.grossPnL - exitCosts.commission);
  };

  for (let index = 0; index < candles.length; index += 1) {
    const bar = candles[index]!;

    if (pending && position === null) {
      const signal = pending;
      pending = null;
      const rawEntry = bar.open;
      const entryPrice = entryFillPrice(
        signal.side,
        rawEntry - halfSpread,
        rawEntry + halfSpread,
        config.slippagePips,
        config.instrument,
      );
      const stopDistance = Math.abs(entryPrice - signal.stop);
      const validPrices =
        signal.side === 'buy'
          ? signal.stop < entryPrice && signal.target > entryPrice
          : signal.stop > entryPrice && signal.target < entryPrice;

      if (!validPrices || stopDistance <= 0) {
        skippedForGap += 1;
      } else {
        const riskAmount = (balance * config.riskPerTradePct) / 100;
        const rawLots = riskAmount / (stopDistance * spec.contractSize);
        const stepped = Math.floor(rawLots / spec.lotStep + 1e-9) * spec.lotStep;
        const lots = Number(stepped.toFixed(4));
        if (lots < spec.minLot) {
          skippedForSize += 1;
        } else {
          const cappedLots = Math.min(lots, spec.maxLot);
          const units = unitsFromLots(config.instrument, cappedLots);
          const commissionEntry = calculateFillCosts(
            config.instrument,
            units,
            costModel,
          ).commission;
          position = {
            side: signal.side,
            entryTime: bar.time,
            entryIndex: index,
            entryPrice,
            stop: signal.stop,
            target: signal.target,
            lots: cappedLots,
            units,
            riskAmount: round(stopDistance * units),
            commissionEntry,
          };
          balance = round(balance - commissionEntry);
        }
      }
    }

    if (position) {
      const barsHeld = index - position.entryIndex;
      const exit = detectExit(position, bar, barsHeld, config.maxHoldBars, halfSpread);
      if (exit) {
        settle(position, exit.executablePrice, bar.time, exit.reason);
        position = null;
        equityCurve.push({ time: bar.time, equity: balance });
        continue;
      }
    }

    if (position === null && index >= strategy.warmupBars && index < candles.length - 1) {
      const signal = strategy.evaluate(snapshot(index));
      if (signal) pending = signal;
    }

    let equity = balance;
    if (position) {
      const mark = bar.close + (position.side === 'buy' ? -halfSpread : halfSpread);
      const unrealized = calculateUnrealizedPnl(
        position.side,
        position.entryPrice,
        mark,
        position.units,
      );
      equity = round(balance + unrealized.pnl);
    }
    equityCurve.push({ time: bar.time, equity });
  }

  // Close any position still open at the end of the data.
  if (position) {
    const bar = candles[candles.length - 1]!;
    settle(
      position,
      D(bar.close)
        .plus(position.side === 'buy' ? -halfSpread : halfSpread)
        .toNumber(),
      bar.time,
      'time',
    );
    position = null;
    const lastPoint = equityCurve[equityCurve.length - 1];
    if (lastPoint) lastPoint.equity = balance;
    else equityCurve.push({ time: bar.time, equity: balance });
  }

  if (skippedForSize > 0) {
    warnings.push(
      `${skippedForSize} signal(s) were skipped because the risk-based size was below the minimum lot.`,
    );
  }
  if (skippedForGap > 0) {
    warnings.push(
      `${skippedForGap} signal(s) were skipped because the next-bar open invalidated the stop/target geometry.`,
    );
  }
  if (trades.length === 0) {
    warnings.push('No trades were generated in this period.');
  }

  const metrics = computeMetrics(trades, config.initialEquity, equityCurve);
  const splitMetrics = buildSplitMetrics(trades, split, config.initialEquity);
  const outOfSampleStart = Date.parse(split.outOfSample.from);
  const signalTimeByEntryTime = new Map(
    candles.slice(1).map((bar, index) => [bar.time, candles[index]!.time]),
  );
  const outOfSampleEvidence = trades.filter((trade) => {
    const signalTime = signalTimeByEntryTime.get(trade.entryTime);
    return (
      trade.exitTime >= outOfSampleStart &&
      signalTime !== undefined &&
      signalTime >= outOfSampleStart
    );
  });
  const evidenceMetrics = computeMetrics(
    outOfSampleEvidence,
    splitMetrics.outOfSample.startingEquity,
  );
  const verdict = classifyVerdict(evidenceMetrics);

  const excludedFromEvidence = splitMetrics.outOfSample.trades - outOfSampleEvidence.length;
  if (excludedFromEvidence > 0) {
    warnings.push(
      `${excludedFromEvidence} trade(s) closed out of sample but were signaled earlier and are excluded from the out-of-sample verdict.`,
    );
  }
  if (evidenceMetrics.trades < MIN_OUT_OF_SAMPLE_TRADES) {
    warnings.push(
      `Out-of-sample evidence is thin (${evidenceMetrics.trades} trades, need at least ${MIN_OUT_OF_SAMPLE_TRADES}). Do not claim this strategy is profitable.`,
    );
  } else if (evidenceMetrics.netPnl <= 0) {
    warnings.push(
      'Out-of-sample net P&L is not positive. In-sample profits do not establish an edge.',
    );
  }

  return {
    id,
    engineVersion: BACKTEST_ENGINE_VERSION,
    reproducibility,
    accountingVersion: ACCOUNTING_VERSION,
    inputHash,
    createdAt: now().toISOString(),
    config,
    metrics,
    trades,
    equityCurve,
    warnings,
    split,
    strategy: {
      id: strategy.id,
      name: strategy.name,
      implementationVersion: strategy.implementationVersion,
      warmupBars: strategy.warmupBars,
    },
    assumptions,
    candleCount: candles.length,
    splitMetrics,
    verdict,
  };
}

function orNull(value: number | null | undefined): number | null {
  return value === undefined || value === null || !Number.isFinite(value) ? null : value;
}

function buildSplitMetrics(
  trades: readonly BacktestTrade[],
  split: BacktestRun['split'],
  initialEquity: number,
): BacktestSplitMetrics {
  const developmentEnd = Date.parse(split.development.to);
  const validationEnd = Date.parse(split.validation.to);

  const developmentTrades = trades.filter((trade) => trade.exitTime < developmentEnd);
  const validationTrades = trades.filter(
    (trade) => trade.exitTime >= developmentEnd && trade.exitTime < validationEnd,
  );
  const outOfSampleTrades = trades.filter((trade) => trade.exitTime >= validationEnd);

  const development = computeMetrics(
    developmentTrades,
    initialEquity,
    equityCurveFromTrades(developmentTrades, initialEquity),
  );
  const validationStarting = development.endingEquity;
  const validation = computeMetrics(
    validationTrades,
    validationStarting,
    equityCurveFromTrades(validationTrades, validationStarting),
  );
  const outOfSampleStarting = validation.endingEquity;
  const outOfSample = computeMetrics(
    outOfSampleTrades,
    outOfSampleStarting,
    equityCurveFromTrades(outOfSampleTrades, outOfSampleStarting),
  );

  return { development, validation, outOfSample };
}

function classifyVerdict(outOfSample: BacktestSplitMetrics['outOfSample']): BacktestVerdict {
  if (outOfSample.trades < MIN_OUT_OF_SAMPLE_TRADES) return 'insufficient-evidence';
  return outOfSample.netPnl > 0 ? 'out-of-sample-profitable' : 'out-of-sample-not-profitable';
}
