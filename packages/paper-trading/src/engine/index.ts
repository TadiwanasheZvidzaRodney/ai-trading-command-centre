import { reconcileAccount, round, toIso, type CostModel, type RiskConfig } from '@atc/shared';
import type {
  PaperOrderInput,
  PaperOrder,
  PaperPosition,
  ClosedTrade,
  PaperAccountSnapshot,
  PerformanceMetrics,
  ClosureRequest,
  ClosureResult,
} from '../types.js';
import { OrderExecutor } from './order-executor.js';
import { PositionTracker } from './position-tracker.js';
import { PnLCalculator } from './pnl-calculator.js';

/**
 * Paper Trading Engine: Main orchestrator for simulated trading.
 *
 * Features:
 * - Order management (submit, modify, cancel, execute)
 * - Position tracking (open, update, close)
 * - P&L calculation (unrealized, realized, metrics)
 * - Account state management
 * - Trade journal
 */
export class PaperTradingEngine {
  private balance: number;
  private startingBalance: number;
  private orders: Map<string, PaperOrder> = new Map();
  private orderIdempotency: Map<string, PaperOrder> = new Map();
  private positionTracker: PositionTracker;
  private orderExecutor: OrderExecutor;
  private pnlCalculator: PnLCalculator;
  private peakEquity: number;

  constructor(riskConfig: RiskConfig, pipSize: Record<string, number>, costModel?: CostModel) {
    this.balance = riskConfig.startingBalance;
    this.startingBalance = riskConfig.startingBalance;
    this.peakEquity = this.startingBalance;
    this.positionTracker = new PositionTracker();
    this.orderExecutor = new OrderExecutor(riskConfig, pipSize);
    if (costModel) {
      this.orderExecutor.setCommission(costModel.commissionPerLot);
      this.orderExecutor.setSlippage(costModel.slippagePips);
    }
    this.pnlCalculator = new PnLCalculator();
  }

  /**
   * Submit a new order.
   * Returns immediately with pending status.
   */
  submitOrder(input: PaperOrderInput): PaperOrder {
    // Check idempotency
    const existing = this.orderIdempotency.get(input.idempotencyKey);
    if (existing) {
      return existing;
    }

    const order = this.orderExecutor.submitOrder(input);
    this.orders.set(order.id, order);
    this.orderIdempotency.set(input.idempotencyKey, order);

    return order;
  }

  /**
   * Execute a pending order immediately with current market prices.
   */
  executeOrder(
    orderId: string,
    bid: number,
    ask: number,
    timestamp: string,
  ): { success: boolean; order: PaperOrder; reason?: string } {
    const order = this.orders.get(orderId);
    if (!order) {
      return { success: false, order: {} as PaperOrder, reason: 'Order not found' };
    }

    if (order.status !== 'pending') {
      return { success: false, order, reason: `Cannot execute ${order.status} order` };
    }

    const result = this.orderExecutor.executeMarketOrder(order, bid, ask, timestamp);
    if (result.success) {
      const executedOrder = result.order;
      this.orders.set(orderId, executedOrder);

      // Auto-open position
      const position = this.positionTracker.openPosition(executedOrder);
      this.positionTracker.updatePosition(position.id, order.side === 'buy' ? bid : ask);
      this.updateBalance();

      return {
        success: true,
        order: executedOrder,
        reason: `Position opened: ${position.id}`,
      };
    }

    return { success: false, order: result.order, reason: result.result?.reason };
  }

  /**
   * Modify a pending order.
   */
  modifyOrder(
    orderId: string,
    updates: Partial<Omit<PaperOrder, 'id' | 'status' | 'filledAt' | 'filledPrice' | 'createdAt'>>,
  ): { success: boolean; order: PaperOrder; reason?: string } {
    const order = this.orders.get(orderId);
    if (!order) {
      return { success: false, order: {} as PaperOrder, reason: 'Order not found' };
    }

    if (order.status !== 'pending') {
      return { success: false, order, reason: `Cannot modify ${order.status} order` };
    }

    try {
      const modified = this.orderExecutor.modifyOrder(order, updates);
      this.orders.set(orderId, modified);
      return { success: true, order: modified };
    } catch (error) {
      return {
        success: false,
        order,
        reason: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Cancel a pending order.
   */
  cancelOrder(orderId: string): { success: boolean; order: PaperOrder; reason?: string } {
    const order = this.orders.get(orderId);
    if (!order) {
      return { success: false, order: {} as PaperOrder, reason: 'Order not found' };
    }

    if (order.status !== 'pending') {
      return { success: false, order, reason: `Cannot cancel ${order.status} order` };
    }

    try {
      const cancelled = this.orderExecutor.cancelOrder(order);
      this.orders.set(orderId, cancelled);
      return { success: true, order: cancelled };
    } catch (error) {
      return {
        success: false,
        order,
        reason: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Update position with current market price.
   */
  updatePosition(positionId: string, currentPrice: number): PaperPosition | null {
    return this.positionTracker.updatePosition(positionId, currentPrice);
  }

  /**
   * Check for closure triggers (stop/target hits).
   */
  checkClosureTriggers(
    positionId: string,
    bid: number,
    ask: number,
  ): { shouldClose: boolean; reason?: 'stop' | 'target' } {
    return this.positionTracker.checkClosureTriggers(positionId, bid, ask);
  }

  /**
   * Close a position.
   */
  closePosition(request: ClosureRequest): ClosureResult {
    const position = this.positionTracker.getPosition(request.positionId);
    const result = this.positionTracker.closePosition(
      request.positionId,
      request.closePrice,
      request.reason,
      request.timestamp,
      position?.spreadAtEntry ?? 0,
      0, // closePrice is already an execution price
      position?.entryCommission ?? 0, // same per-side fee model frozen on entry
      request.notes,
    );

    if (result.success && result.closedTrade) {
      this.updateBalance();
      const trade = result.closedTrade;
      const order = this.orders.get(trade.orderId);
      if (order)
        Object.assign(order, {
          status: 'closed',
          exitPrice: trade.exitPrice,
          closedAt: trade.closedAt,
          pnl: trade.netPnL,
          rMultiple: trade.rMultiple,
          closeReason: trade.closeReason,
        });
    }

    return result;
  }

  /**
   * Cash balance excludes marked P&L, but includes entry fees already paid.
   */
  private updateBalance(): void {
    const realizedPnL = this.positionTracker.getTotalRealizedPnL();
    const openFees = this.positionTracker
      .getOpenPositions()
      .reduce((sum, p) => sum + p.entryCommission, 0);
    this.balance = reconcileAccount(this.startingBalance, realizedPnL, openFees, 0).balance;
  }

  /**
   * Get current account snapshot.
   */
  getAccountSnapshot(timestamp: string): PaperAccountSnapshot {
    this.updateBalance();

    const closedTrades = this.positionTracker.getClosedTrades();
    const metrics = this.pnlCalculator.calculatePerformanceMetrics(
      closedTrades,
      this.startingBalance,
      this.balance,
    );

    const unrealizedPnL = this.positionTracker.getTotalUnrealizedPnL();
    const equity = round(this.balance + unrealizedPnL);
    const totalPnL = round(equity - this.startingBalance);
    const totalPnLPct = (totalPnL / this.startingBalance) * 100;

    // Calculate daily P&L
    const today = toIso(timestamp).slice(0, 10);
    const onDate = (value: string): boolean => toIso(value).slice(0, 10) === today;
    const openPositions = this.positionTracker.getOpenPositions();
    const dailyPnL = round(
      closedTrades.reduce(
        (sum, trade) =>
          sum -
          (onDate(trade.openedAt) ? (trade.entryCommission ?? 0) : 0) +
          (onDate(trade.closedAt) ? trade.grossPnL - (trade.exitCommission ?? 0) : 0),
        0,
      ) - openPositions.reduce((sum, p) => sum + (onDate(p.openedAt) ? p.entryCommission : 0), 0),
    );
    const dailyPnLPct = (dailyPnL / this.startingBalance) * 100;

    this.peakEquity = Math.max(this.peakEquity, equity);
    const drawdown = this.pnlCalculator.calculateDrawdown(equity, this.peakEquity);

    const openOrders = Array.from(this.orders.values()).filter((o) => o.status === 'pending');

    return {
      timestamp,
      equity,
      balance: this.balance,
      startingBalance: this.startingBalance,
      totalPnL,
      totalPnLPct: Number(totalPnLPct.toFixed(2)),
      dailyPnL,
      dailyPnLPct: Number(dailyPnLPct.toFixed(2)),
      drawdown: drawdown.drawdown,
      drawdownPct: drawdown.drawdownPct,
      maxDrawdown: metrics.maxDrawdown,
      maxDrawdownPct: metrics.maxDrawdownPct,
      openPositions: openPositions.length,
      openOrders: openOrders.length,
      totalTrades: metrics.trades,
      wins: metrics.wins,
      losses: metrics.losses,
      breakeven: metrics.breakeven,
      winRate: metrics.winRate,
      averageWin: metrics.averageWin,
      averageLoss: metrics.averageLoss,
      profitFactor: metrics.profitFactor,
      expectancy: metrics.expectancy,
      averageR: metrics.averageR,
      totalR: metrics.totalR,
    };
  }

  /**
   * Get all open positions.
   */
  getOpenPositions(): PaperPosition[] {
    return this.positionTracker.getOpenPositions();
  }

  /**
   * Get a specific position.
   */
  getPosition(positionId: string): PaperPosition | null {
    return this.positionTracker.getPosition(positionId);
  }

  /**
   * Get all orders.
   */
  getAllOrders(): PaperOrder[] {
    return Array.from(this.orders.values());
  }

  /**
   * Get pending orders.
   */
  getPendingOrders(): PaperOrder[] {
    return Array.from(this.orders.values()).filter((o) => o.status === 'pending');
  }

  /**
   * Get an order.
   */
  getOrder(orderId: string): PaperOrder | null {
    return this.orders.get(orderId) || null;
  }

  /**
   * Get all closed trades.
   */
  getClosedTrades(): ClosedTrade[] {
    return this.positionTracker.getClosedTrades();
  }

  /**
   * Get performance metrics.
   */
  getPerformanceMetrics(): PerformanceMetrics {
    const closedTrades = this.positionTracker.getClosedTrades();
    return this.pnlCalculator.calculatePerformanceMetrics(
      closedTrades,
      this.startingBalance,
      this.balance,
    );
  }

  /**
   * Reset paper account to starting balance (for testing).
   */
  reset(newStartingBalance: number = this.startingBalance): void {
    this.balance = newStartingBalance;
    this.startingBalance = newStartingBalance;
    this.peakEquity = newStartingBalance;
    this.orders.clear();
    this.orderIdempotency.clear();
    this.positionTracker.reset();
  }
}
