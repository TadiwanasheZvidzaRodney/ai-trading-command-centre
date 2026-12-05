import { INSTRUMENTS, type BacktestConfig, type BacktestTrade, type Candle } from '@atc/shared';
import { describe, expect, it } from 'vitest';
import { runBacktest } from '../engine.js';
import { emaSeries } from '../indicators.js';
import { computeMetrics } from '../metrics.js';
import type { BacktestStrategy } from '../types.js';

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);

function candle(index: number, values: Partial<Candle> = {}): Candle {
  const close = values.close ?? 100 + index;
  return {
    time: START + index * DAY,
    open: values.open ?? close,
    high: values.high ?? Math.max(values.open ?? close, close) + 1,
    low: values.low ?? Math.min(values.open ?? close, close) - 1,
    close,
    volume: null,
  };
}

function config(overrides: Partial<BacktestConfig> = {}): BacktestConfig {
  return {
    instrument: 'XAU/USD',
    timeframe: '1d',
    from: new Date(START).toISOString(),
    to: new Date(START + 60 * DAY).toISOString(),
    strategyId: 'test',
    initialEquity: 10_000,
    riskPerTradePct: 1,
    spreadPips: 0,
    commissionPerLot: 0,
    slippagePips: 0,
    maxHoldBars: 1,
    ...overrides,
  };
}

function signalAt(
  signalIndex: number,
  side: 'buy' | 'sell',
  stop: number,
  target: number,
): BacktestStrategy {
  return {
    id: 'test-signal',
    implementationVersion: '1',
    name: 'Test signal',
    description: 'Emits one signal at a fixed index.',
    warmupBars: 1,
    evaluate(context) {
      if (context.index !== signalIndex) return null;
      return {
        side,
        referencePrice: context.candles[context.index]!.close,
        stop,
        target,
        reason: 'test signal',
      };
    },
  };
}

describe('backtesting engine', () => {
  it.each([1, 100])(
    'charges both commissions on a flat trade with maxHoldBars=%s',
    (maxHoldBars) => {
      const candles = Array.from({ length: 6 }, (_, index) =>
        candle(index, {
          open: 100,
          close: 100,
          high: 100,
          low: 100,
        }),
      );
      const result = runBacktest({
        candles,
        config: config({ commissionPerLot: 7, maxHoldBars }),
        strategy: signalAt(2, 'buy', 99, 200),
      });
      expect(result.accountingVersion).toBe(2);
      expect(result.trades).toHaveLength(1);
      expect(result.trades[0]).toMatchObject({
        grossPnL: 0,
        pnl: -14,
        costs: 14,
        entryCommission: 7,
        exitCommission: 7,
      });
      expect(result.metrics.netPnl).toBe(-14);
      expect(result.metrics.endingEquity).toBe(9986);
      expect(result.equityCurve.at(-1)?.equity).toBe(9986);
      expect(result.equityCurve[3]?.equity).toBe(9993);
    },
  );

  it('enters at the next bar open, never at the signal bar close', () => {
    const candles = [
      candle(0, { open: 100, high: 101, low: 99, close: 100 }),
      candle(1, { open: 100, high: 101, low: 99, close: 100 }),
      candle(2, { open: 100, high: 101, low: 99, close: 100 }),
      candle(3, { open: 150, high: 151, low: 149, close: 150 }),
      candle(4, { open: 150, high: 151, low: 149, close: 150 }),
      candle(5, { open: 150, high: 151, low: 149, close: 150 }),
    ];

    const result = runBacktest({
      candles,
      config: config(),
      strategy: signalAt(2, 'buy', 90, 400),
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    });

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]!.entryTime).toBe(candles[3]!.time);
    expect(result.trades[0]!.entryPrice).toBe(150);
    expect(result.trades[0]!.entryPrice).not.toBe(candles[2]!.close);
  });

  it('is reproducible from the same stored configuration and candles', () => {
    const candles = Array.from({ length: 28 }, (_, index) => candle(index));
    const strategy = signalAt(5, 'buy', 80, 200);
    const now = () => new Date('2026-03-01T00:00:00.000Z');

    const first = runBacktest({ candles, config: config(), strategy, now });
    const second = runBacktest({ candles, config: config(), strategy, now });

    expect(second.inputHash).toBe(first.inputHash);
    expect(second.id).toBe(first.id);
    expect(second.trades).toEqual(first.trades);
    expect(second.metrics).toEqual(first.metrics);
    expect(second.createdAt).toBe(first.createdAt);
  });

  it('does not claim reproducibility from a manual implementation version', () => {
    const result = runBacktest({
      candles: Array.from({ length: 28 }, (_, index) => candle(index)),
      config: config(),
      strategy: signalAt(5, 'buy', 80, 200),
    });
    expect(result.reproducibility).toMatchObject({ verified: false });
    expect(result.warnings.join(' ')).toContain('implementation');
  });

  it('distinguishes strategy implementation versions in input identity', () => {
    const data = Array.from({ length: 28 }, (_, index) => candle(index));
    const strategy = { ...signalAt(5, 'buy', 80, 200), implementationVersion: '1' };
    const first = runBacktest({ candles: data, config: config(), strategy });
    const second = runBacktest({
      candles: data,
      config: config(),
      strategy: { ...strategy, implementationVersion: '2' },
    });

    expect(second.inputHash).not.toBe(first.inputHash);
    expect(first.strategy).toMatchObject({ implementationVersion: '1' });
  });

  it('distinguishes changes to instrument sizing assumptions in input identity', () => {
    const data = Array.from({ length: 28 }, (_, index) => candle(index));
    const strategy = signalAt(5, 'buy', 80, 200);
    const original = INSTRUMENTS['XAU/USD'].contractSize;
    const first = runBacktest({ candles: data, config: config(), strategy });
    try {
      INSTRUMENTS['XAU/USD'].contractSize = original + 1;
      const second = runBacktest({ candles: data, config: config(), strategy });
      expect(second.inputHash).not.toBe(first.inputHash);
    } finally {
      INSTRUMENTS['XAU/USD'].contractSize = original;
    }
  });

  it('distinguishes strategy warmup assumptions in input identity', () => {
    const data = Array.from({ length: 28 }, (_, index) => candle(index));
    const strategy = signalAt(5, 'buy', 80, 200);
    const first = runBacktest({ candles: data, config: config(), strategy });
    const second = runBacktest({
      candles: data,
      config: config(),
      strategy: { ...strategy, warmupBars: 10 },
    });
    expect(second.inputHash).not.toBe(first.inputHash);
  });

  it('changes results in the expected direction when costs rise', () => {
    const candles = Array.from({ length: 10 }, (_, index) =>
      candle(index, {
        open: 100 + index * 2,
        high: 101 + index * 2,
        low: 99 + index * 2,
        close: 100 + index * 2,
      }),
    );
    const strategy = signalAt(2, 'buy', 80, 200);

    const free = runBacktest({
      candles,
      config: config({ spreadPips: 0, commissionPerLot: 0, slippagePips: 0 }),
      strategy,
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    });
    const costly = runBacktest({
      candles,
      config: config({ spreadPips: 5, commissionPerLot: 20, slippagePips: 2 }),
      strategy,
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    });

    expect(free.trades).toHaveLength(1);
    expect(costly.trades).toHaveLength(1);
    expect(costly.trades[0]!.costs).toBeGreaterThan(free.trades[0]!.costs);
    expect(costly.metrics.netPnl).toBeLessThan(free.metrics.netPnl);
  });

  it('assumes the stop when a bar touches both stop and target', () => {
    const candles = [
      candle(0, { open: 100, high: 101, low: 99, close: 100 }),
      candle(1, { open: 100, high: 101, low: 99, close: 100 }),
      candle(2, { open: 100, high: 101, low: 99, close: 100 }),
      candle(3, { open: 100, high: 130, low: 70, close: 100 }),
      candle(4, { open: 100, high: 101, low: 99, close: 100 }),
    ];

    const result = runBacktest({
      candles,
      config: config({ maxHoldBars: 10 }),
      strategy: signalAt(2, 'buy', 90, 110),
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    });
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]!.exitReason).toBe('stop');
    expect(result.trades[0]!.pnl).toBeLessThan(0);
  });

  it.each([
    {
      side: 'buy' as const,
      label: 'long target mid-only touch',
      high: 105,
      low: 99,
      reason: 'time',
      exitPrice: 99,
    },
    {
      side: 'buy' as const,
      label: 'long target bid boundary',
      high: 106,
      low: 99,
      reason: 'target',
      exitPrice: 105,
    },
    {
      side: 'buy' as const,
      label: 'long stop bid boundary',
      high: 101,
      low: 96,
      reason: 'stop',
      exitPrice: 95,
    },
    {
      side: 'buy' as const,
      label: 'long stop not touched on bid',
      high: 101,
      low: 96.01,
      reason: 'time',
      exitPrice: 99,
    },
    {
      side: 'sell' as const,
      label: 'short target mid-only touch',
      high: 101,
      low: 95,
      reason: 'time',
      exitPrice: 101,
    },
    {
      side: 'sell' as const,
      label: 'short target ask boundary',
      high: 101,
      low: 94,
      reason: 'target',
      exitPrice: 95,
    },
    {
      side: 'sell' as const,
      label: 'short stop ask boundary',
      high: 104,
      low: 99,
      reason: 'stop',
      exitPrice: 105,
    },
    {
      side: 'sell' as const,
      label: 'short stop not touched on ask',
      high: 103.99,
      low: 99,
      reason: 'time',
      exitPrice: 101,
    },
  ])('uses executable prices for $label', ({ side, high, low, reason, exitPrice }) => {
    const data = [
      candle(0, { open: 100, close: 100, high: 100, low: 100 }),
      candle(1, { open: 100, close: 100, high: 100, low: 100 }),
      candle(2, { open: 100, close: 100, high: 100, low: 100 }),
      candle(3, { open: 100, close: 100, high, low }),
      candle(4, { open: 100, close: 100, high: 100, low: 100 }),
    ];
    const result = runBacktest({
      candles: data,
      config: config({ spreadPips: 20, maxHoldBars: 100 }),
      strategy: signalAt(1, side, side === 'buy' ? 95 : 105, side === 'buy' ? 105 : 95),
    });
    expect(result.trades[0]).toMatchObject({ exitReason: reason, exitPrice });
    expect(result.trades[0]!.exitTime).toBe(data[reason === 'time' ? 4 : 3]!.time);
    expect(result.engineVersion).toBe(3);
  });

  it.each([
    { side: 'buy' as const, open: 94, stop: 95, target: 105, reason: 'stop', exitPrice: 92.98 },
    { side: 'buy' as const, open: 110, stop: 95, target: 105, reason: 'target', exitPrice: 108.98 },
    { side: 'sell' as const, open: 110, stop: 105, target: 95, reason: 'stop', exitPrice: 111.02 },
    { side: 'sell' as const, open: 90, stop: 105, target: 95, reason: 'target', exitPrice: 91.02 },
  ])(
    'uses executable gap-open price and slippage for $side $reason',
    ({ side, open, stop, target, reason, exitPrice }) => {
      const flat = { open: 100, close: 100, high: 100, low: 100 };
      const data = [
        candle(0, flat),
        candle(1, flat),
        candle(2, flat),
        candle(3, { open, high: open, low: open, close: open }),
      ];
      const result = runBacktest({
        candles: data,
        config: config({ spreadPips: 20, slippagePips: 0.2, maxHoldBars: 100 }),
        strategy: signalAt(1, side, stop, target),
      });
      expect(result.trades[0]).toMatchObject({ exitReason: reason, exitPrice });
    },
  );

  it.each([
    { side: 'buy' as const, high: 106, low: 96, stop: 95, target: 105 },
    { side: 'sell' as const, high: 104, low: 94, stop: 105, target: 95 },
  ])(
    'assumes the stop first when both executable $side levels are touched',
    ({ side, high, low, stop, target }) => {
      const flat = { open: 100, close: 100, high: 100, low: 100 };
      const result = runBacktest({
        candles: [
          candle(0, flat),
          candle(1, flat),
          candle(2, flat),
          candle(3, { ...flat, high, low }),
        ],
        config: config({ spreadPips: 20, maxHoldBars: 100 }),
        strategy: signalAt(1, side, stop, target),
      });
      expect(result.trades[0]).toMatchObject({ exitReason: 'stop', exitPrice: stop });
    },
  );

  it.each([
    { side: 'buy' as const, high: 105.03, stop: 95, target: 105, reason: 'target', price: 105 },
    { side: 'sell' as const, high: 104.97, stop: 105, target: 95, reason: 'stop', price: 105 },
  ])(
    'handles fractional half-spread $side boundaries exactly',
    ({ side, high, stop, target, reason, price }) => {
      const flat = { open: 100, close: 100, high: 100, low: 100 };
      const result = runBacktest({
        candles: [candle(0, flat), candle(1, flat), candle(2, flat), candle(3, { ...flat, high })],
        config: config({ spreadPips: 0.6, maxHoldBars: 100 }),
        strategy: signalAt(1, side, stop, target),
      });
      expect(result.trades[0]).toMatchObject({ exitReason: reason, exitPrice: price });
    },
  );

  it('never looks ahead when computing indicators', () => {
    const candles = Array.from({ length: 50 }, (_, index) =>
      candle(index, { close: 100 + Math.sin(index / 3) * 10 }),
    );
    const full = emaSeries(
      candles.map((item) => item.close),
      9,
    );

    for (const index of [8, 20, 40]) {
      const truncated = emaSeries(
        candles.slice(0, index + 1).map((item) => item.close),
        9,
      );
      expect(truncated[index]).toBeCloseTo(full[index] as number, 10);
    }
  });

  it('splits the period and refuses a profitability claim without out-of-sample evidence', () => {
    const candles = Array.from({ length: 40 }, (_, index) => candle(index, { close: 100 }));
    const result = runBacktest({
      candles,
      config: config({ maxHoldBars: 1 }),
      strategy: signalAt(3, 'buy', 90, 200),
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    });

    expect(result.split.development.to).toBe('2026-02-06T00:00:00.000Z');
    expect(result.split.validation.to).toBe('2026-02-18T00:00:00.000Z');
    expect(result.split.outOfSample.from).toBe('2026-02-18T00:00:00.000Z');
    expect(result.verdict).toBe('insufficient-evidence');
    expect(result.warnings.join(' ')).toContain('Do not claim this strategy is profitable');
  });

  it('does not credit a cross-boundary trade before it closes', () => {
    const candles = Array.from({ length: 30 }, (_, index) =>
      candle(index, {
        open: index >= 27 ? 101 : 100,
        close: index >= 27 ? 101 : 100,
        high: index >= 27 ? 101.1 : 100.1,
        low: index >= 27 ? 100.9 : 99.9,
      }),
    );
    const result = runBacktest({
      candles,
      config: config({ to: new Date(START + 30 * DAY).toISOString(), maxHoldBars: 10 }),
      strategy: signalAt(16, 'buy', 99, 200),
    });

    expect(result.trades[0]).toMatchObject({
      entryTime: START + 17 * DAY,
      exitTime: START + 27 * DAY,
      pnl: 100,
    });
    expect(result.splitMetrics.development.netPnl).toBe(0);
    expect(result.splitMetrics.validation.startingEquity).toBe(10_000);
    expect(result.splitMetrics.outOfSample.startingEquity).toBe(10_000);
    expect(result.splitMetrics.outOfSample.netPnl).toBe(100);
    expect(result.splitMetrics.outOfSample.endingEquity).toBe(10_100);
  });

  it('attributes an exit exactly at a split boundary to the new period', () => {
    const candles = Array.from({ length: 30 }, (_, index) =>
      candle(index, {
        open: index >= 18 ? 101 : 100,
        close: index >= 18 ? 101 : 100,
        high: index >= 18 ? 101.1 : 100.1,
        low: index >= 18 ? 100.9 : 99.9,
      }),
    );
    const result = runBacktest({
      candles,
      config: config({ to: new Date(START + 30 * DAY).toISOString() }),
      strategy: signalAt(16, 'buy', 99, 200),
    });

    expect(result.trades[0]!.exitTime).toBe(START + 18 * DAY);
    expect(result.splitMetrics.development.netPnl).toBe(0);
    expect(result.splitMetrics.validation.startingEquity).toBe(10_000);
    expect(result.splitMetrics.validation.netPnl).toBe(100);
    expect(result.splitMetrics.outOfSample.startingEquity).toBe(10_100);
  });

  it('excludes signals from before the out-of-sample boundary from its verdict', () => {
    const candles = Array.from({ length: 180 }, (_, index) => {
      const price = 100 + index * 0.1;
      return candle(index, { open: price, high: price + 0.01, low: price - 0.01, close: price });
    });
    const strategy: BacktestStrategy = {
      id: 'boundary-signals',
      implementationVersion: '1',
      name: 'Boundary signals',
      description: 'Emits a signal just before and nine signals after the split.',
      warmupBars: 1,
      evaluate(context) {
        if (
          context.index !== 143 &&
          (context.index < 146 || context.index > 170 || (context.index - 146) % 3 !== 0)
        )
          return null;
        const price = context.candles[context.index]!.close;
        return {
          side: 'buy',
          referencePrice: price,
          stop: price - 1,
          target: price + 20,
          reason: 'test',
        };
      },
    };
    const result = runBacktest({
      candles,
      config: config({ to: new Date(START + 180 * DAY).toISOString() }),
      strategy,
    });

    expect(result.splitMetrics.outOfSample.trades).toBe(10);
    expect(result.verdict).toBe('insufficient-evidence');
    expect(result.warnings.join(' ')).toContain('9');
  });

  it('classifies the verdict using qualifying signals rather than earlier losing trades', () => {
    const candles = Array.from({ length: 180 }, (_, index) => {
      const price = index < 145 ? 100 : 99 + (index - 145) * 0.1;
      return candle(index, { open: price, high: price + 0.01, low: price - 0.01, close: price });
    });
    const strategy: BacktestStrategy = {
      id: 'boundary-loss',
      implementationVersion: '1',
      name: 'Boundary loss',
      description: 'Emits one pre-split losing signal and ten profitable out-of-sample signals.',
      warmupBars: 1,
      evaluate(context) {
        if (
          context.index !== 143 &&
          (context.index < 146 || context.index > 173 || (context.index - 146) % 3 !== 0)
        )
          return null;
        const price = context.candles[context.index]!.close;
        return {
          side: 'buy',
          referencePrice: price,
          stop: price - 1,
          target: price + 20,
          reason: 'test',
        };
      },
    };
    const result = runBacktest({
      candles,
      config: config({ to: new Date(START + 180 * DAY).toISOString() }),
      strategy,
    });

    expect(result.splitMetrics.outOfSample.trades).toBe(11);
    expect(result.splitMetrics.outOfSample.netPnl).toBeLessThan(0);
    expect(result.verdict).toBe('out-of-sample-profitable');
  });

  it('rejects periods with too little history instead of fabricating results', () => {
    const candles = [candle(0), candle(1)];
    const result = runBacktest({
      candles,
      config: config(),
      strategy: signalAt(0, 'buy', 90, 200),
      now: () => new Date('2026-03-01T00:00:00.000Z'),
    });

    expect(result.trades).toHaveLength(0);
    expect(result.verdict).toBe('insufficient-evidence');
    expect(result.warnings.join(' ')).toContain('Insufficient candle history');
  });

  it('computes metrics that reconcile with the trade list', () => {
    const trades: BacktestTrade[] = [
      {
        id: 'a',
        side: 'buy',
        entryTime: 1,
        exitTime: 2,
        entryPrice: 100,
        exitPrice: 110,
        quantityLots: 1,
        pnl: 100,
        rMultiple: 1,
        exitReason: 'target',
        costs: 10,
      },
      {
        id: 'b',
        side: 'sell',
        entryTime: 3,
        exitTime: 4,
        entryPrice: 100,
        exitPrice: 105,
        quantityLots: 1,
        pnl: -50,
        rMultiple: -0.5,
        exitReason: 'stop',
        costs: 10,
      },
    ];

    const metrics = computeMetrics(trades, 10_000);
    expect(metrics.trades).toBe(2);
    expect(metrics.wins).toBe(1);
    expect(metrics.losses).toBe(1);
    expect(metrics.winRate).toBe(50);
    expect(metrics.netPnl).toBe(50);
    expect(metrics.grossProfit).toBe(100);
    expect(metrics.grossLoss).toBe(50);
    expect(metrics.profitFactor).toBe(2);
    expect(metrics.expectancy).toBe(25);
    expect(metrics.averageR).toBe(0.25);
    expect(metrics.endingEquity).toBe(10_050);
  });
});
