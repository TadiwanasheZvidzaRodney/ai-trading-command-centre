import { INSTRUMENTS } from './constants';
import { D, roundTo, sum } from './money';
import type { EquityPoint, InstrumentSymbol, OrderSide, PerformanceMetrics } from './types';

/** v2: execution friction is embedded in fills; only commissions move cash. */
export const ACCOUNTING_VERSION = 2;

export function round(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) throw new Error('Accounting values must be finite');
  return roundTo(value, decimals);
}

export function lotsFromUnits(instrument: InstrumentSymbol, quantityUnits: number): number {
  return D(quantityUnits).div(INSTRUMENTS[instrument].contractSize).toNumber();
}

export function unitsFromLots(instrument: InstrumentSymbol, quantityLots: number): number {
  return D(quantityLots).times(INSTRUMENTS[instrument].contractSize).toNumber();
}

export function priceDistanceToPips(instrument: InstrumentSymbol, distance: number): number {
  return D(distance).div(INSTRUMENTS[instrument].pipSize).toNumber();
}

export function pipsToPriceDistance(instrument: InstrumentSymbol, pips: number): number {
  return D(pips).times(INSTRUMENTS[instrument].pipSize).toNumber();
}

export function pipValuePerLot(instrument: InstrumentSymbol): number {
  const spec = INSTRUMENTS[instrument];
  return D(spec.contractSize).times(spec.pipSize).toNumber();
}

export function entryFillPrice(
  side: OrderSide,
  bid: number,
  ask: number,
  slippagePips: number,
  instrument: InstrumentSymbol,
): number {
  const slippage = pipsToPriceDistance(instrument, slippagePips);
  return roundTo(
    D(side === 'buy' ? ask : bid).plus(side === 'buy' ? slippage : -slippage),
    INSTRUMENTS[instrument].pricePrecision,
  );
}

export function exitFillPrice(
  side: OrderSide,
  bid: number,
  ask: number,
  slippagePips: number,
  instrument: InstrumentSymbol,
): number {
  const slippage = pipsToPriceDistance(instrument, slippagePips);
  return roundTo(
    D(side === 'buy' ? bid : ask).plus(side === 'buy' ? -slippage : slippage),
    INSTRUMENTS[instrument].pricePrecision,
  );
}

export interface CostModel {
  /** USD per lot per side, not a round-trip fee. */
  commissionPerLot: number;
  slippagePips: number;
}

export interface FillCosts {
  lots: number;
  commission: number;
  /** USD attribution only; already embedded in the execution price. */
  slippage: number;
  /** Cash debit only. Do not subtract slippage again. */
  total: number;
}

export function calculateFillCosts(
  instrument: InstrumentSymbol,
  quantityUnits: number,
  model: CostModel,
): FillCosts {
  const lots = lotsFromUnits(instrument, quantityUnits);
  const commission = roundTo(D(lots).times(model.commissionPerLot), 2);
  return {
    lots,
    commission,
    slippage: roundTo(D(lots).times(model.slippagePips).times(pipValuePerLot(instrument)), 2),
    total: commission,
  };
}

export interface ClosedPnl {
  grossPnL: number;
  costs: number;
  netPnL: number;
  /** Net return on entry notional, not on account equity. */
  pnlPct: number;
  rMultiple: number | null;
}

export function calculateClosedPnl(args: {
  instrument?: InstrumentSymbol;
  side: OrderSide;
  entryPrice: number;
  exitPrice: number;
  stopPrice: number;
  quantityUnits: number;
  entryCosts: number;
  exitCosts: number;
  /** Frozen at entry; moving a stop must not rewrite historical R. */
  initialRiskAmount?: number;
}): ClosedPnl {
  const gross = D(args.exitPrice)
    .minus(args.entryPrice)
    .times(args.side === 'buy' ? 1 : -1)
    .times(args.quantityUnits);
  const costs = roundTo(D(args.entryCosts).plus(args.exitCosts), 2);
  const grossPnL = roundTo(gross, 2);
  const netPnL = roundTo(D(grossPnL).minus(costs), 2);
  const notional = D(args.entryPrice).times(args.quantityUnits);
  const risk =
    args.initialRiskAmount ??
    D(args.entryPrice).minus(args.stopPrice).abs().times(args.quantityUnits).toNumber();
  return {
    grossPnL,
    costs,
    netPnL,
    pnlPct: notional.gt(0) ? roundTo(D(netPnL).div(notional).times(100), 2) : 0,
    rMultiple: risk > 0 ? roundTo(D(netPnL).div(risk), 4) : null,
  };
}

export function calculateUnrealizedPnl(
  side: OrderSide,
  entryPrice: number,
  currentPrice: number,
  quantityUnits: number,
): { pnl: number; pct: number } {
  const pnl = D(currentPrice)
    .minus(entryPrice)
    .times(side === 'buy' ? 1 : -1)
    .times(quantityUnits);
  const notional = D(entryPrice).times(quantityUnits);
  return {
    pnl: roundTo(pnl, 2),
    pct: notional.gt(0) ? roundTo(pnl.div(notional).times(100), 2) : 0,
  };
}

export function calculateSpreadPips(
  instrument: InstrumentSymbol,
  bid: number | null,
  ask: number | null,
): number | null {
  if (bid === null || ask === null || !Number.isFinite(bid) || !Number.isFinite(ask) || ask < bid) {
    return null;
  }
  return priceDistanceToPips(instrument, D(ask).minus(bid).toNumber());
}

export function reconcileAccount(
  startingBalance: number,
  closedNetPnL: number,
  openEntryCosts: number,
  unrealizedPnL: number,
): { balance: number; equity: number; totalPnL: number } {
  const balance = roundTo(D(startingBalance).plus(closedNetPnL).minus(openEntryCosts), 2);
  const equity = roundTo(D(balance).plus(unrealizedPnL), 2);
  return { balance, equity, totalPnL: roundTo(D(equity).minus(startingBalance), 2) };
}

export function maxDrawdownFromCurve(
  curve: readonly EquityPoint[],
  startingEquity: number,
): { maxDrawdown: number; maxDrawdownPct: number } {
  let peak = startingEquity;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  for (const { equity } of curve) {
    peak = Math.max(peak, equity);
    const drawdown = D(peak).minus(equity).toNumber();
    maxDrawdown = Math.max(maxDrawdown, drawdown);
    maxDrawdownPct = Math.max(maxDrawdownPct, peak > 0 ? (drawdown / peak) * 100 : 0);
  }
  return { maxDrawdown: round(maxDrawdown), maxDrawdownPct: round(maxDrawdownPct) };
}

export interface AccountingResult {
  pnl: number;
  rMultiple?: number | null;
  time?: number;
}

export function equityCurveFromResults(
  trades: readonly AccountingResult[],
  startingEquity: number,
): EquityPoint[] {
  let equity = D(startingEquity);
  return [
    { time: 0, equity: startingEquity },
    ...trades.map((trade, index) => {
      equity = equity.plus(trade.pnl);
      return { time: trade.time ?? index + 1, equity: roundTo(equity, 2) };
    }),
  ];
}

export function computePerformanceMetrics(
  trades: readonly AccountingResult[],
  startingEquity: number,
  equityCurve?: readonly EquityPoint[],
): PerformanceMetrics {
  const results = trades.map((trade) => round(trade.pnl));
  const wins = results.filter((pnl) => pnl > 0);
  const losses = results.filter((pnl) => pnl < 0);
  const grossProfit = round(sum(wins));
  const grossLoss = round(Math.abs(sum(losses)));
  const netPnl = round(sum(results));
  const rs = trades
    .map((trade) => trade.rMultiple)
    .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
  const drawdown = maxDrawdownFromCurve(
    equityCurve ?? equityCurveFromResults(trades, startingEquity),
    startingEquity,
  );
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: results.length - wins.length - losses.length,
    winRate: trades.length ? round((wins.length / trades.length) * 100) : 0,
    netPnl,
    grossProfit,
    grossLoss,
    expectancy: trades.length ? round(netPnl / trades.length) : 0,
    profitFactor: grossLoss > 0 ? round(grossProfit / grossLoss) : null,
    averageWin: wins.length ? round(grossProfit / wins.length) : 0,
    averageLoss: losses.length ? round(grossLoss / losses.length) : 0,
    averageR: rs.length ? round(sum(rs) / rs.length) : null,
    totalR: rs.length ? round(sum(rs)) : null,
    ...drawdown,
    startingEquity: round(startingEquity),
    endingEquity: round(D(startingEquity).plus(netPnl).toNumber()),
  };
}
