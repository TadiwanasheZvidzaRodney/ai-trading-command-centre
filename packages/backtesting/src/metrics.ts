import {
  computePerformanceMetrics,
  equityCurveFromResults,
  type BacktestTrade,
  type EquityPoint,
  type PerformanceMetrics,
} from '@atc/shared';

export { maxDrawdownFromCurve } from '@atc/shared';

export function equityCurveFromTrades(
  trades: readonly BacktestTrade[],
  startingEquity: number,
): EquityPoint[] {
  return equityCurveFromResults(
    trades.map((trade) => ({
      pnl: trade.pnl,
      rMultiple: trade.rMultiple,
      time: trade.exitTime,
    })),
    startingEquity,
  );
}

export function computeMetrics(
  trades: readonly BacktestTrade[],
  startingEquity: number,
  equityCurve?: readonly EquityPoint[],
): PerformanceMetrics {
  return computePerformanceMetrics(trades, startingEquity, equityCurve);
}
