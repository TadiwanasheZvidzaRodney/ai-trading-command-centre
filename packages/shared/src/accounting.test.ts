import { describe, expect, it } from 'vitest';
import {
  calculateClosedPnl,
  calculateFillCosts,
  calculateUnrealizedPnl,
  computePerformanceMetrics,
  entryFillPrice,
  exitFillPrice,
  maxDrawdownFromCurve,
  reconcileAccount,
  unitsFromLots,
} from './accounting';
import { INSTRUMENTS, INSTRUMENT_SYMBOLS } from './constants';

describe('shared USD accounting', () => {
  for (const instrument of INSTRUMENT_SYMBOLS) {
    for (const side of ['buy', 'sell'] as const) {
      it(`reconciles a one-lot ${side} for ${instrument} without double-charging friction`, () => {
        const pip = INSTRUMENTS[instrument].pipSize;
        const mid = instrument === 'XAU/USD' ? 2000 : 1.1;
        const direction = side === 'buy' ? 1 : -1;
        const units = unitsFromLots(instrument, 1);
        const entry = entryFillPrice(side, mid - pip, mid + pip, 0.5, instrument);
        const exitMid = mid + direction * 10 * pip;
        const exit = exitFillPrice(side, exitMid - pip, exitMid + pip, 0.5, instrument);
        const costs = calculateFillCosts(instrument, units, {
          commissionPerLot: 7,
          slippagePips: 0.5,
        });
        const result = calculateClosedPnl({
          instrument,
          side,
          entryPrice: entry,
          exitPrice: exit,
          stopPrice: entry - direction * 10 * pip,
          quantityUnits: units,
          entryCosts: costs.total,
          exitCosts: costs.total,
        });
        expect(result).toMatchObject({ grossPnL: 70, netPnL: 56, costs: 14, rMultiple: 0.56 });
        expect(costs.slippage).toBe(5); // Embedded, not an additional cash deduction.
        expect(reconcileAccount(10_000, result.netPnL, 0, 0)).toEqual({
          balance: 10_056,
          equity: 10_056,
          totalPnL: 56,
        });
      });
    }
  }

  it('separates cash, paid entry fees and unrealized P&L', () => {
    expect(reconcileAccount(10_000, 100, 7, -30)).toEqual({
      balance: 10_093,
      equity: 10_063,
      totalPnL: 63,
    });
  });

  it('uses net P&L for return percentage and the frozen initial risk for R', () => {
    expect(
      calculateClosedPnl({
        side: 'buy',
        entryPrice: 100,
        exitPrice: 101,
        quantityUnits: 100,
        stopPrice: 100,
        initialRiskAmount: 100,
        entryCosts: 7,
        exitCosts: 7,
      }),
    ).toMatchObject({ grossPnL: 100, netPnL: 86, pnlPct: 0.86, rMultiple: 0.86 });
  });

  it('returns null R when initial risk is undefined, rather than manufacturing zero R', () => {
    expect(
      calculateClosedPnl({
        side: 'sell',
        entryPrice: 100,
        exitPrice: 90,
        quantityUnits: 100,
        stopPrice: 100,
        entryCosts: 0,
        exitCosts: 0,
      }).rMultiple,
    ).toBeNull();
  });

  it('rounds cash at the cents boundary without binary floating-point drift', () => {
    expect(
      calculateFillCosts('EUR/USD', 1000, {
        commissionPerLot: 0.5,
        slippagePips: 0,
      }).commission,
    ).toBe(0.01);
    expect(calculateUnrealizedPnl('buy', 1.05, 1.05005, 100_000).pnl).toBe(5);
    expect(calculateUnrealizedPnl('buy', 1, 0.995, 1).pnl).toBe(-0.01);
  });

  it('preserves cents at the minimum gold lot without confusing lots and ounces', () => {
    const units = unitsFromLots('XAU/USD', 0.01);
    expect(units).toBe(1);
    const costs = calculateFillCosts('XAU/USD', units, { commissionPerLot: 7, slippagePips: 0 });
    expect(
      calculateClosedPnl({
        side: 'buy',
        entryPrice: 2000,
        exitPrice: 2000.01,
        stopPrice: 1999,
        quantityUnits: units,
        entryCosts: costs.total,
        exitCosts: costs.total,
      }),
    ).toMatchObject({ grossPnL: 0.01, costs: 0.14, netPnL: -0.13, rMultiple: -0.13 });
  });

  it.each([
    [[], 0, 0, 0, null],
    [[10, 20], 2, 0, 0, null],
    [[-10, -20], 0, 2, 0, 0],
    [[0, 0], 0, 0, 2, null],
    [[20, -10, 0], 1, 1, 1, 2],
  ])(
    'classifies %j with defined zero and nullable metrics',
    (pnls, wins, losses, breakeven, factor) => {
      const metrics = computePerformanceMetrics(
        (pnls as number[]).map((pnl) => ({ pnl, rMultiple: pnl / 10 })),
        10_000,
      );
      expect(metrics).toMatchObject({ wins, losses, breakeven, profitFactor: factor });
      expect(metrics.wins + metrics.losses + metrics.breakeven).toBe(metrics.trades);
      expect(metrics.endingEquity).toBe(10_000 + metrics.netPnl);
      if (metrics.trades) expect(metrics.totalR).not.toBeNull();
    },
  );

  it('preserves a valid total R of zero while ignoring missing R', () => {
    expect(
      computePerformanceMetrics(
        [
          { pnl: 10, rMultiple: 1 },
          { pnl: -10, rMultiple: -1 },
          { pnl: 0, rMultiple: null },
        ],
        1000,
      ),
    ).toMatchObject({ averageR: 0, totalR: 0 });
  });

  it('computes percentage drawdown against each peak, independently of dollar drawdown', () => {
    expect(
      maxDrawdownFromCurve(
        [
          { time: 1, equity: 50 }, // 50% from 100
          { time: 2, equity: 1000 },
          { time: 3, equity: 900 }, // larger dollar loss, but only 10%
        ],
        100,
      ),
    ).toEqual({ maxDrawdown: 100, maxDrawdownPct: 50 });
  });
});
