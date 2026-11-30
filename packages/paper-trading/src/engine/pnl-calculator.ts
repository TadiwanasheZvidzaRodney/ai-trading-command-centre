import {
  calculateClosedPnl,
  calculateUnrealizedPnl,
  computePerformanceMetrics,
  maxDrawdownFromCurve,
  round,
  type OrderSide,
} from '@atc/shared';
import type { ClosedTrade, PerformanceMetrics } from '../types.js';

/** Compatibility facade. Quantities here are base units, never lots. */
export class PnLCalculator {
  calculateUnrealizedPnL(
    side: OrderSide,
    entryPrice: number,
    currentPrice: number,
    quantityUnits: number,
  ): number {
    return calculateUnrealizedPnl(side, entryPrice, currentPrice, quantityUnits).pnl;
  }

  calculateUnrealizedPnLPct(side: OrderSide, entryPrice: number, currentPrice: number): number {
    return calculateUnrealizedPnl(side, entryPrice, currentPrice, 1).pct;
  }

  /** Prices already include spread/slippage; slippage is attribution, not a cash debit. */
  calculateClosedTradePnL(
    side: OrderSide,
    entryPrice: number,
    exitPrice: number,
    quantityUnits: number,
    commission = 0,
    _slippage = 0,
  ): { grossPnL: number; netPnL: number; pnLPct: number } {
    const result = calculateClosedPnl({
      side,
      entryPrice,
      exitPrice,
      quantityUnits,
      stopPrice: entryPrice,
      entryCosts: commission,
      exitCosts: 0,
    });
    return { grossPnL: result.grossPnL, netPnL: result.netPnL, pnLPct: result.pnlPct };
  }

  calculateRMultiple(
    side: OrderSide,
    entryPrice: number,
    exitPrice: number,
    stopPrice: number,
    quantityUnits: number,
    commission = 0,
    _slippage = 0,
  ): number | null {
    return calculateClosedPnl({
      side,
      entryPrice,
      exitPrice,
      quantityUnits,
      stopPrice,
      entryCosts: commission,
      exitCosts: 0,
    }).rMultiple;
  }

  calculateDrawdown(equity: number, peakEquity: number): { drawdown: number; drawdownPct: number } {
    const result = maxDrawdownFromCurve([{ time: 0, equity }], peakEquity);
    return { drawdown: result.maxDrawdown, drawdownPct: result.maxDrawdownPct };
  }

  calculatePerformanceMetrics(
    closedTrades: ClosedTrade[],
    startingEquity: number,
    _endingEquity: number,
  ): PerformanceMetrics {
    const ordered = [...closedTrades].sort(
      (a, b) => Date.parse(a.closedAt) - Date.parse(b.closedAt),
    );
    const results = ordered.map((trade) => ({ pnl: trade.netPnL, rMultiple: trade.rMultiple }));
    const metrics = computePerformanceMetrics(results, startingEquity);
    return {
      ...metrics,
      bestTrade: results.length ? Math.max(...results.map((trade) => trade.pnl)) : null,
      worstTrade: results.length ? Math.min(...results.map((trade) => trade.pnl)) : null,
      avgWinLossRatio:
        metrics.averageLoss > 0 ? round(metrics.averageWin / metrics.averageLoss) : null,
    };
  }
}
