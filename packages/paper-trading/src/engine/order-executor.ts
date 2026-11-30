import { randomUUID } from 'node:crypto';
import {
  calculateFillCosts,
  calculateSpreadPips,
  entryFillPrice,
  unitsFromLots,
  type InstrumentSymbol,
  type OrderSide,
  type RiskConfig,
} from '@atc/shared';
import type { PaperOrder, PaperOrderInput, OrderExecutionResult, FillResult } from '../types.js';

/**
 * Order executor for paper trading.
 * Simulates order execution with realistic fills including spread, slippage, and commission.
 */
export class OrderExecutor {
  private slippagePips: number;
  private commissionPerLot: number;

  constructor(_riskConfig: RiskConfig, _pipSize: Record<string, number>) {
    this.slippagePips = 0.5; // Default 0.5 pips slippage
    this.commissionPerLot = 5; // Default $5 per lot
  }

  /**
   * Submit a new market order.
   * Returns a pending order ready for execution.
   */
  submitOrder(input: PaperOrderInput): PaperOrder {
    return {
      id: randomUUID(),
      idempotencyKey: input.idempotencyKey,
      instrument: input.instrument,
      side: input.side,
      type: input.type,
      quantityLots: input.quantityLots,
      requestedPrice: input.requestedPrice || null,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      status: 'pending',
      createdAt: new Date().toISOString(),
      filledAt: null,
      filledPrice: null,
      exitPrice: null,
      closedAt: null,
      spreadAtEntry: null,
      slippage: 0,
      commission: 0,
      pnl: null,
      rMultiple: null,
      closeReason: null,
      notes: '',
      riskDecision: input.riskDecision || null,
    };
  }

  /**
   * Execute a market order immediately.
   * Applies spread, slippage, and commission realistically.
   */
  executeMarketOrder(
    order: PaperOrder,
    bid: number,
    ask: number,
    timestamp: string,
  ): { success: boolean; order: PaperOrder; result?: OrderExecutionResult } {
    if (order.type !== 'market') {
      return {
        success: false,
        order,
        result: { success: false, reason: 'Only market orders supported' },
      };
    }

    const fill = this.calculateFill(order.instrument, order.side, order.quantityLots, bid, ask);

    const updatedOrder: PaperOrder = {
      ...order,
      status: 'filled',
      filledPrice: fill.fillPrice,
      filledAt: timestamp,
      spreadAtEntry: fill.spread,
      slippage: fill.slippage,
      commission: fill.commission,
    };

    return {
      success: true,
      order: updatedOrder,
      result: {
        success: true,
        fillPrice: fill.fillPrice,
        fillTime: timestamp,
      },
    };
  }

  /**
   * Calculate fill details (spread, slippage, commission).
   */
  calculateFill(
    instrument: InstrumentSymbol,
    side: OrderSide,
    quantityLots: number,
    bid: number,
    ask: number,
  ): FillResult {
    const fillPrice = entryFillPrice(side, bid, ask, this.slippagePips, instrument);
    const costs = calculateFillCosts(instrument, unitsFromLots(instrument, quantityLots), {
      slippagePips: this.slippagePips,
      commissionPerLot: this.commissionPerLot,
    });

    return {
      fillPrice,
      spread: calculateSpreadPips(instrument, bid, ask) ?? 0,
      slippage: costs.slippage,
      commission: costs.commission,
      totalCost: costs.total,
    };
  }

  /**
   * Modify an existing order (pending orders only).
   */
  modifyOrder(
    order: PaperOrder,
    updates: Partial<Omit<PaperOrder, 'id' | 'status' | 'filledAt' | 'filledPrice' | 'createdAt'>>,
  ): PaperOrder {
    if (order.status !== 'pending') {
      throw new Error(`Cannot modify ${order.status} order`);
    }

    return { ...order, ...updates };
  }

  /**
   * Cancel a pending order.
   */
  cancelOrder(order: PaperOrder): PaperOrder {
    if (order.status !== 'pending') {
      throw new Error(`Cannot cancel ${order.status} order`);
    }

    return {
      ...order,
      status: 'cancelled',
      closedAt: new Date().toISOString(),
    };
  }

  /**
   * Set slippage for all orders.
   */
  setSlippage(pips: number): void {
    if (pips < 0) {
      throw new Error('Slippage cannot be negative');
    }
    this.slippagePips = pips;
  }

  /**
   * Set commission per lot.
   */
  setCommission(amountUSD: number): void {
    if (amountUSD < 0) {
      throw new Error('Commission cannot be negative');
    }
    this.commissionPerLot = amountUSD;
  }
}
