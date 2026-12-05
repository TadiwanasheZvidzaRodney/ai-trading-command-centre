import type { Env } from '@atc/config';
import type { CalendarService } from '@atc/economic-calendar';
import type { MarketDataService } from '@atc/market-data';
import {
  INSTRUMENTS,
  ACCOUNTING_VERSION,
  INSTRUMENT_SYMBOLS,
  computePerformanceMetrics,
  reconcileAccount,
  assessPaperQuote,
  PAPER_QUOTE_MAX_AGE_SECONDS,
  roundDownToStep,
  D,
  type InstrumentSymbol,
  type OrderSide,
  type RiskConfig,
  type Quote,
} from '@atc/shared';
import { riskConfigFromEnv } from '@atc/config';
import type { ClientSession, Db } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { AppError } from '../errors.js';
import { withPaperTransaction } from '../db/transactions.js';
import {
  calculateClosedPnl,
  calculateFillCosts,
  calculateSpreadPips,
  calculateUnrealizedPnl,
  entryFillPrice,
  exitFillPrice,
  round,
  unitsFromLots,
} from './pricing.js';
import {
  evaluateRisk,
  type KillSwitchState,
  type RiskGateResult,
  type RiskOpenOrder,
  type RiskOpenPosition,
} from './risk-gate.js';

type Doc = Record<string, unknown>;

export interface PaperTradingLogger {
  info?(context: Record<string, unknown>, message: string): void;
  warn?(context: Record<string, unknown>, message: string): void;
  error?(context: Record<string, unknown>, message: string): void;
}

export interface PaperTradingServiceOptions {
  db: Db;
  env: Env;
  marketData?: MarketDataService;
  calendar?: CalendarService;
  logger?: PaperTradingLogger;
  now?: () => Date;
}

export interface QuoteContext {
  instrument: InstrumentSymbol;
  bid: number | null;
  ask: number | null;
  spreadPips: number | null;
  quotedAt: string | null;
  quote: Quote | null;
  rejectionReason?: string;
}

export interface PaperAccountState {
  balance: number;
  equity: number;
  startingBalance: number;
  realizedPnL: number;
  unrealizedPnL: number;
  dailyPnL: number;
  openEntryCosts: number;
  valuationStale: boolean;
  openPositions: RiskOpenPosition[];
  openOrders: RiskOpenOrder[];
}

export interface EventRiskAssessment {
  available: boolean;
  minutesUntilNext: number | null;
}

export interface CreateOrderInput {
  idempotencyKey: string;
  instrument: InstrumentSymbol;
  side: OrderSide;
  type: 'market' | 'limit';
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  quantity?: number;
  riskPct?: number;
  limitPrice?: number;
  notes?: string;
}

export interface CreateOrderResult {
  order: Doc;
  position: Doc | null;
  risk: RiskGateResult;
  duplicate: boolean;
}

export class PaperRiskRejectedError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PaperRiskRejectedError';
  }
}

const DAY_MS = 86_400_000;

/**
 * Database-backed paper trading service.
 *
 * All monetary values are USD. `quantity` is expressed in base-asset units
 * (for example 10,000 EUR), while lot counts are derived from the instrument
 * contract specification. This keeps P&L arithmetic honest.
 */
export class PaperTradingService {
  private readonly db: Db;
  private readonly env: Env;
  private readonly marketData: MarketDataService | undefined;
  private readonly calendar: CalendarService | undefined;
  private readonly logger: PaperTradingLogger | undefined;
  private readonly now: () => Date;
  readonly riskConfig: RiskConfig;

  constructor(options: PaperTradingServiceOptions) {
    this.db = options.db;
    this.env = options.env;
    this.marketData = options.marketData;
    this.calendar = options.calendar;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
    this.riskConfig = riskConfigFromEnv(options.env);
  }

  private get orders() {
    return this.db.collection('paper_orders');
  }
  private get positions() {
    return this.db.collection('paper_positions');
  }
  private get trades() {
    return this.db.collection('paper_trades');
  }
  private get settings() {
    return this.db.collection('settings');
  }

  async getKillSwitch(session?: ClientSession): Promise<KillSwitchState> {
    const doc = await this.settings.findOne({ key: 'kill-switch' }, { session });
    if (!doc) return { enabled: false };
    return {
      enabled: Boolean(doc.enabled),
      reason: typeof doc.reason === 'string' ? doc.reason : undefined,
      updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : undefined,
    };
  }

  async setKillSwitch(enabled: boolean, reason = ''): Promise<KillSwitchState> {
    const updatedAt = this.now().toISOString();
    await withPaperTransaction(this.db, async (session) => {
      await this.settings.updateOne(
        { key: 'kill-switch' },
        { $set: { key: 'kill-switch', enabled, reason, updatedAt } },
        { upsert: true, session },
      );
    });
    return { enabled, reason, updatedAt };
  }

  async getQuote(instrument: InstrumentSymbol): Promise<QuoteContext> {
    return (
      (await this.getQuotes([instrument])).get(instrument) ?? this.quoteContext(instrument, null)
    );
  }

  private quoteContext(instrument: InstrumentSymbol, value: unknown): QuoteContext {
    const checked = assessPaperQuote(value, instrument, this.now());
    if (!checked.ok)
      return {
        instrument,
        bid: null,
        ask: null,
        spreadPips: null,
        quotedAt: null,
        quote: null,
        rejectionReason: checked.reason,
      };
    const quote = checked.quote;
    return {
      instrument,
      bid: quote.bid,
      ask: quote.ask,
      spreadPips: calculateSpreadPips(instrument, quote.bid, quote.ask),
      quotedAt: quote.observedAt,
      quote,
    };
  }

  private requireQuote(context: QuoteContext): Quote & { bid: number; ask: number } {
    const checked = assessPaperQuote(context.quote, context.instrument, this.now());
    if (!checked.ok || checked.quote.bid === null || checked.quote.ask === null) {
      throw new PaperRiskRejectedError(
        'QUOTE_UNAVAILABLE',
        !checked.ok ? checked.reason : 'Bid/ask unavailable',
      );
    }
    return checked.quote as Quote & { bid: number; ask: number };
  }

  async getQuotes(
    instruments: readonly InstrumentSymbol[],
  ): Promise<Map<InstrumentSymbol, QuoteContext>> {
    const map = new Map<InstrumentSymbol, QuoteContext>();
    if (!this.marketData || instruments.length === 0) return map;
    try {
      const batch = await this.marketData.getQuotes(instruments);
      for (const instrument of instruments) {
        const quote = batch.quotes.find((item) => item.instrument === instrument);
        map.set(instrument, this.quoteContext(instrument, quote));
      }
    } catch (error) {
      this.logger?.warn?.({ err: error }, 'Batch quote fetch failed for paper trading');
    }
    return map;
  }

  async nextHighImpactMinutes(instrument: InstrumentSymbol): Promise<number | null> {
    return (await this.eventRisk(instrument)).minutesUntilNext;
  }

  async eventRisk(instrument: InstrumentSymbol): Promise<EventRiskAssessment> {
    if (!this.calendar) return { available: false, minutesUntilNext: null };
    try {
      const now = this.now();
      const feed = await this.calendar.getCalendar({ limit: 500 });
      const weekStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - now.getUTCDay()),
      );
      const weekEnd = new Date(weekStart.getTime() + 7 * DAY_MS);
      const horizonEnd = now.getTime() + DAY_MS;
      const fetchedAt = Date.parse(feed.fetchedAt);
      const hasMalformedEvent = feed.events.some((event) => {
        const scheduled = Date.parse(event.scheduledAt);
        return (
          !Number.isFinite(scheduled) ||
          scheduled < weekStart.getTime() ||
          scheduled >= weekEnd.getTime() ||
          event.impact === 'unknown'
        );
      });
      const coverageValid =
        !feed.error &&
        feed.skippedCount === 0 &&
        feed.events.length > 0 &&
        feed.events.length < 500 &&
        Number.isFinite(fetchedAt) &&
        fetchedAt <= now.getTime() &&
        !hasMalformedEvent &&
        Date.parse(feed.weekStart) === weekStart.getTime() &&
        Date.parse(feed.weekEnd) === weekEnd.getTime() &&
        weekEnd.getTime() > horizonEnd;
      if (!coverageValid) return { available: false, minutesUntilNext: null };

      const upcoming = feed.events
        .filter(
          (event) =>
            event.impact === 'high' &&
            (event.instruments.includes(instrument) || event.instruments.includes('XAU/USD')),
        )
        .map((event) => Date.parse(event.scheduledAt))
        .filter((scheduled) => scheduled >= now.getTime())
        .sort((a, b) => a - b)[0];
      if (upcoming === undefined) return { available: true, minutesUntilNext: null };
      return {
        available: true,
        minutesUntilNext: Math.max(0, Math.round((upcoming - now.getTime()) / 60_000)),
      };
    } catch (error) {
      this.logger?.warn?.({ err: error }, 'Calendar unavailable for event blackout check');
      return { available: false, minutesUntilNext: null };
    }
  }

  private assertFreshAccount(state: PaperAccountState): void {
    if (state.valuationStale) {
      throw new PaperRiskRejectedError(
        'VALUATION_UNAVAILABLE',
        'Open positions require current market valuation before changing exposure',
      );
    }
  }

  private rejectRisk(risk: RiskGateResult): void {
    if (risk.approved) return;
    throw new PaperRiskRejectedError(
      risk.code ?? 'RISK_REJECTED',
      risk.reasons[0] ?? 'Trade rejected by risk limits',
      {
        checks: risk.checks,
        riskAmount: risk.riskAmount,
        riskPct: risk.riskPct,
        rewardRisk: risk.rewardRisk,
        leverage: risk.leverage,
      },
    );
  }

  private async evaluatePlan(
    args: {
      instrument: InstrumentSymbol;
      side: OrderSide;
      entry: number;
      stop: number;
      target: number;
      quantity: number;
      quote: QuoteContext;
      excludeOrderId?: string;
      projectedDailyCost?: number;
      event?: EventRiskAssessment;
      markQuotes?: Map<InstrumentSymbol, QuoteContext>;
      account?: PaperAccountState;
    },
    session?: ClientSession,
  ): Promise<{ risk: RiskGateResult; account: PaperAccountState }> {
    this.requireQuote(args.quote);
    if (!args.account) await this.markToMarket(session, args.markQuotes);
    const [account, killSwitch, event] = await Promise.all([
      args.account ? Promise.resolve(args.account) : this.getAccountState(session),
      this.getKillSwitch(session),
      args.event ? Promise.resolve(args.event) : this.eventRisk(args.instrument),
    ]);
    this.assertFreshAccount(account);
    const spec = INSTRUMENTS[args.instrument];
    const openOrders = args.excludeOrderId
      ? account.openOrders.filter((order) => order.orderId !== args.excludeOrderId)
      : account.openOrders;
    const risk = evaluateRisk({
      instrument: args.instrument,
      side: args.side,
      entry: args.entry,
      stop: args.stop,
      target: args.target,
      quantityLots: args.quantity / spec.contractSize,
      equity: account.equity,
      dailyPnL: account.dailyPnL,
      openPositions: account.openPositions,
      openOrders,
      spreadPips: args.quote.spreadPips,
      nextHighImpactMinutes: event.minutesUntilNext,
      eventDataAvailable: event.available,
      valuationAvailable: !account.valuationStale,
      commissionPerLot: this.env.PAPER_COMMISSION_PER_LOT,
      projectedDailyCost: args.projectedDailyCost,
      killSwitch,
      riskConfig: this.riskConfig,
    });
    return { risk, account };
  }

  async validatePlan(input: {
    instrument: InstrumentSymbol;
    side: OrderSide;
    entry: number;
    stop: number;
    target: number;
    quantity: number;
  }): Promise<RiskGateResult> {
    await this.markToMarket();
    const [account, quote, killSwitch, event] = await Promise.all([
      this.getAccountState(),
      this.getQuote(input.instrument),
      this.getKillSwitch(),
      this.eventRisk(input.instrument),
    ]);
    this.assertFreshAccount(account);
    const spec = INSTRUMENTS[input.instrument];
    return evaluateRisk({
      instrument: input.instrument,
      side: input.side,
      entry: input.entry,
      stop: input.stop,
      target: input.target,
      quantityLots: input.quantity / spec.contractSize,
      equity: account.equity,
      dailyPnL: account.dailyPnL,
      openPositions: account.openPositions,
      openOrders: account.openOrders,
      spreadPips: quote.spreadPips,
      nextHighImpactMinutes: event.minutesUntilNext,
      eventDataAvailable: event.available,
      valuationAvailable: !account.valuationStale,
      commissionPerLot: this.env.PAPER_COMMISSION_PER_LOT,
      killSwitch,
      riskConfig: this.riskConfig,
    });
  }

  async getAccountState(session?: ClientSession): Promise<PaperAccountState> {
    const [allTrades, openPositions, openOrders] = await Promise.all([
      this.trades.find({}, { session }).toArray(),
      this.positions.find({ status: 'open' }, { session }).toArray(),
      this.orders.find({ status: 'pending' }, { session }).toArray(),
    ]);

    const startingBalance = this.env.PAPER_STARTING_BALANCE;
    const realizedPnL = round(
      allTrades.reduce((sum, trade) => sum + numberOrZero(trade.realizedPnL), 0),
    );
    const unrealizedPnL = round(
      openPositions.reduce((sum, position) => sum + numberOrZero(position.unrealizedPnL), 0),
    );
    const openEntryCosts = round(
      openPositions.reduce((sum, position) => sum + entryCommission(position), 0),
    );
    const balances = reconcileAccount(startingBalance, realizedPnL, openEntryCosts, unrealizedPnL);

    const startOfDay = new Date(this.now().toISOString().slice(0, 10)).getTime();
    const endOfDay = startOfDay + DAY_MS;
    const isToday = (time: unknown): boolean => {
      const value = Date.parse(String(time));
      return value >= startOfDay && value < endOfDay;
    };
    // Cash P&L: book each commission on its execution date, including trades
    // that opened yesterday and closed today. Legacy records retain their net.
    const dailyPnL = round(
      allTrades.reduce((sum, trade) => {
        if (trade.accountingVersion !== ACCOUNTING_VERSION) {
          return sum + (isToday(trade.closedAt) ? numberOrZero(trade.realizedPnL) : 0);
        }
        return (
          sum -
          (isToday(trade.openedAt) ? numberOrZero(trade.entryCommission) : 0) +
          (isToday(trade.closedAt)
            ? numberOrZero(trade.grossPnL) - numberOrZero(trade.exitCommission)
            : 0)
        );
      }, 0) -
        openPositions.reduce(
          (sum, position) => sum + (isToday(position.openedAt) ? entryCommission(position) : 0),
          0,
        ),
    );

    return {
      balance: balances.balance,
      equity: balances.equity,
      startingBalance,
      realizedPnL,
      unrealizedPnL,
      dailyPnL,
      openEntryCosts,
      valuationStale: openPositions.some(
        (position) =>
          position.valuationStale !== false ||
          !Number.isFinite(Date.parse(String(position.valuationObservedAt))) ||
          this.now().getTime() - Date.parse(String(position.valuationObservedAt)) >
            PAPER_QUOTE_MAX_AGE_SECONDS * 1000,
      ),
      openPositions: openPositions.map((position) => this.toRiskPosition(position)),
      openOrders: openOrders.map((order) => this.toRiskOrder(order)),
    };
  }

  private toRiskPosition(position: Doc): RiskOpenPosition {
    const instrument = position.instrument as InstrumentSymbol;
    const entryPrice = numberOrZero(position.entryPrice);
    const stopPrice = numberOrZero(position.stopPrice);
    const quantity = numberOrZero(position.quantity);
    const spec = INSTRUMENTS[instrument];
    return {
      instrument,
      side: position.side as OrderSide,
      quantityLots: quantity / spec.contractSize,
      entryPrice,
      stopLoss: stopPrice,
      riskAmount:
        typeof position.riskAmount === 'number'
          ? position.riskAmount
          : Math.abs(entryPrice - stopPrice) * quantity,
    };
  }

  private toRiskOrder(order: Doc): RiskOpenOrder {
    const instrument = order.instrument as InstrumentSymbol;
    const spec = INSTRUMENTS[instrument];
    return {
      orderId: String(order.orderId ?? ''),
      instrument,
      side: order.side as OrderSide,
      quantityLots: numberOrZero(order.quantity) / spec.contractSize,
      entryPrice: numberOrZero(order.entryPrice),
      stopLoss: numberOrZero(order.stopPrice),
      targetPrice: numberOrZero(order.targetPrice),
      createdAt: String(order.createdAt ?? this.now().toISOString()),
      riskAmount:
        typeof order.riskAmount === 'number'
          ? order.riskAmount
          : Math.abs(numberOrZero(order.entryPrice) - numberOrZero(order.stopPrice)) *
            numberOrZero(order.quantity),
    };
  }

  private deriveQuantity(input: CreateOrderInput, equity: number): number {
    if (input.quantity !== undefined && input.quantity > 0) return input.quantity;
    const spec = INSTRUMENTS[input.instrument];
    const riskPct = input.riskPct ?? this.riskConfig.riskPerTradePct;
    const riskAmount = (equity * riskPct) / 100;
    const stopDistance = D(input.entryPrice).minus(input.stopPrice).abs().toNumber();
    if (stopDistance <= 0) return 0;
    const roundTripCommission = this.env.PAPER_COMMISSION_PER_LOT * 2;
    const riskPerLot = D(stopDistance).times(spec.contractSize).plus(roundTripCommission);
    const lots = D(riskAmount).div(riskPerLot).toNumber();
    const roundedLots = roundDownToStep(lots, spec.lotStep);
    return unitsFromLots(input.instrument, roundedLots);
  }

  private validateQuantity(instrument: InstrumentSymbol, quantity: number): number {
    const spec = INSTRUMENTS[instrument];
    const lots = quantity / spec.contractSize;
    const normalized = roundDownToStep(lots, spec.lotStep);
    if (
      normalized < spec.minLot ||
      normalized > spec.maxLot ||
      Math.abs(normalized - lots) > 1e-8
    ) {
      throw new PaperRiskRejectedError(
        'INVALID_PLAN',
        `Quantity must be between ${spec.minLot} and ${spec.maxLot} lots in ${spec.lotStep}-lot steps`,
      );
    }
    return unitsFromLots(instrument, normalized);
  }

  async createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    const alreadyCreated = await this.orders.findOne({ idempotencyKey: input.idempotencyKey });
    if (alreadyCreated) return this.duplicateOrderResult(alreadyCreated);
    const markQuotes = await this.getQuotes(INSTRUMENT_SYMBOLS);
    const quote = markQuotes.get(input.instrument) ?? (await this.getQuote(input.instrument));
    this.requireQuote(quote);
    const event = await this.eventRisk(input.instrument);

    try {
      return await withPaperTransaction(this.db, async (session) => {
        const existing = await this.orders.findOne(
          { idempotencyKey: input.idempotencyKey },
          { session },
        );
        if (existing) return this.duplicateOrderResult(existing, session);

        const spec = INSTRUMENTS[input.instrument];
        const effectiveEntry =
          input.type === 'market'
            ? entryFillPrice(
                input.side,
                quote.bid!,
                quote.ask!,
                this.env.PAPER_SLIPPAGE_PIPS,
                input.instrument,
              )
            : (input.limitPrice ?? input.entryPrice);
        await this.markToMarket(session, markQuotes);
        const state = await this.getAccountState(session);
        this.assertFreshAccount(state);
        const quantity = this.validateQuantity(
          input.instrument,
          this.deriveQuantity({ ...input, entryPrice: effectiveEntry }, state.equity),
        );
        const { risk } = await this.evaluatePlan(
          {
            instrument: input.instrument,
            side: input.side,
            entry: effectiveEntry,
            stop: input.stopPrice,
            target: input.targetPrice,
            quantity,
            quote,
            projectedDailyCost:
              input.type === 'market'
                ? this.env.PAPER_COMMISSION_PER_LOT * (quantity / spec.contractSize)
                : 0,
            event,
            markQuotes,
            account: state,
          },
          session,
        );
        this.rejectRisk(risk);

        const createdAt = this.now().toISOString();
        const orderId = `order_${randomUUID()}`;
        const order: Doc = {
          id: orderId,
          orderId,
          idempotencyKey: input.idempotencyKey,
          status: input.type === 'market' ? 'filled' : 'pending',
          type: input.type,
          instrument: input.instrument,
          side: input.side,
          entryPrice: effectiveEntry,
          requestedEntryPrice: input.entryPrice,
          stopPrice: input.stopPrice,
          targetPrice: input.targetPrice,
          quantity,
          riskAmount: risk.riskAmount,
          requestedLimitPrice: input.type === 'limit' ? effectiveEntry : null,
          createdAt,
          filledAt: null,
          filledPrice: null,
          closedAt: null,
          closePrice: null,
          notes: input.notes ?? '',
          commission: 0,
          slippage: 0,
          spreadAtEntry: quote.spreadPips,
          riskDecision: { ...risk, computedAt: createdAt },
          lifecycleVersion: 1,
          lifecycleState: input.type === 'market' ? 'filling' : 'pending',
          positionId: null,
        };

        let position: Doc | null = null;
        if (input.type === 'market') {
          const filled = this.buildFill(order, quote);
          Object.assign(order, filled.order);
          position = filled.position;
          order.positionId = position.positionId;
        }

        await this.orders.insertOne(order, { session });
        if (position) {
          await this.positions.insertOne(position, { session });
          await this.orders.updateOne(
            { orderId, status: 'filled' },
            { $set: { lifecycleState: 'complete' } },
            { session },
          );
          order.lifecycleState = 'complete';
        }

        this.logger?.info?.(
          { orderId: order.orderId, instrument: input.instrument, side: input.side },
          'Paper order created',
        );
        return { order, position, risk, duplicate: false };
      });
    } catch (error) {
      const raced = await this.orders.findOne({ idempotencyKey: input.idempotencyKey });
      if (raced) return this.duplicateOrderResult(raced);
      throw error;
    }
  }

  private async duplicateOrderResult(
    order: Doc,
    session?: ClientSession,
  ): Promise<CreateOrderResult> {
    const position = order.positionId
      ? await this.positions.findOne({ positionId: order.positionId }, { session })
      : await this.positions.findOne({ orderId: order.orderId, status: 'open' }, { session });
    return {
      order,
      position,
      risk: (order.riskDecision as RiskGateResult | undefined) ?? emptyRisk(),
      duplicate: true,
    };
  }

  private buildFill(order: Doc, context: QuoteContext): { order: Doc; position: Doc } {
    const source = this.requireQuote(context);
    const { bid, ask } = source;
    const instrument = order.instrument as InstrumentSymbol;
    const side = order.side as OrderSide;
    const quantity = numberOrZero(order.quantity);
    const isLimit = order.type === 'limit';
    const costs = calculateFillCosts(instrument, quantity, {
      commissionPerLot: this.env.PAPER_COMMISSION_PER_LOT,
      slippagePips: isLimit ? 0 : this.env.PAPER_SLIPPAGE_PIPS,
    });
    const marketFillPrice = round(
      entryFillPrice(side, bid, ask, this.env.PAPER_SLIPPAGE_PIPS, instrument),
      INSTRUMENTS[instrument].pricePrecision,
    );
    const limit = numberOrZero(order.requestedLimitPrice ?? order.entryPrice);
    const fillPrice = isLimit
      ? round(
          side === 'buy' ? Math.min(limit, ask) : Math.max(limit, bid),
          INSTRUMENTS[instrument].pricePrecision,
        )
      : marketFillPrice;
    const filledAt = this.now().toISOString();
    const stopPrice = numberOrZero(order.stopPrice);
    const grossRisk = round(Math.abs(fillPrice - stopPrice) * quantity);
    const riskAmount = round(grossRisk + 2 * costs.commission);
    const currentPrice = side === 'buy' ? bid : ask;
    const unrealized = calculateUnrealizedPnl(side, fillPrice, currentPrice, quantity);

    const positionId = `pos_${String(order.orderId)}`;
    return {
      order: {
        ...order,
        accountingVersion: ACCOUNTING_VERSION,
        fillQuote: source,
        status: 'filled',
        filledAt,
        filledPrice: fillPrice,
        commission: costs.commission,
        slippage: costs.slippage,
        spreadAtEntry:
          typeof order.spreadAtEntry === 'number'
            ? order.spreadAtEntry
            : calculateSpreadPips(instrument, bid, ask),
      },
      position: {
        id: positionId,
        positionId,
        orderId: order.orderId,
        instrument,
        side,
        quantity,
        lots: costs.lots,
        entryPrice: fillPrice,
        currentPrice,
        stopPrice,
        initialStopPrice: stopPrice,
        initialRiskAmount: grossRisk,
        targetPrice: numberOrZero(order.targetPrice),
        riskAmount,
        entryCosts: costs.total,
        entryCommission: costs.commission,
        exitCommissionPerLot: this.env.PAPER_COMMISSION_PER_LOT,
        accountingVersion: ACCOUNTING_VERSION,
        commission: costs.commission,
        slippage: costs.slippage,
        unrealizedPnL: unrealized.pnl,
        unrealizedPnLPct: unrealized.pct,
        valuationStale: false,
        valuationObservedAt: source.observedAt,
        valuationProvider: source.provider.id,
        openedAt: filledAt,
        status: 'open',
        riskDecision: order.riskDecision ?? null,
      },
    };
  }

  async fillOrder(orderId: string): Promise<{ order: Doc; position: Doc; duplicate: boolean }> {
    const initial = await this.orders.findOne({ orderId });
    if (!initial) throw new Error('NOT_FOUND');
    if (initial.status !== 'pending') {
      if (initial.status !== 'filled' && initial.status !== 'closed') {
        throw new AppError(409, 'CONFLICT', 'Order is not fillable');
      }
      const position = initial.positionId
        ? await this.positions.findOne({ positionId: initial.positionId })
        : null;
      return { order: initial, position: position ?? (null as unknown as Doc), duplicate: true };
    }
    const instrument = initial.instrument as InstrumentSymbol;
    const markQuotes = await this.getQuotes(INSTRUMENT_SYMBOLS);
    const quote = markQuotes.get(instrument) ?? (await this.getQuote(instrument));
    const source = this.requireQuote(quote);
    const event = await this.eventRisk(instrument);
    return withPaperTransaction(this.db, async (session) => {
      const existing = await this.orders.findOne({ orderId }, { session });
      if (!existing) throw new Error('NOT_FOUND');
      if (existing.status !== 'pending') {
        if (existing.status !== 'filled' && existing.status !== 'closed') {
          throw new AppError(409, 'CONFLICT', 'Order is not fillable');
        }
        const position = existing.positionId
          ? await this.positions.findOne({ positionId: existing.positionId }, { session })
          : null;
        return { order: existing, position: position ?? (null as unknown as Doc), duplicate: true };
      }
      const limit = numberOrZero(existing.requestedLimitPrice ?? existing.entryPrice);
      if (
        existing.type === 'limit' &&
        (existing.side === 'buy' ? source.ask > limit : source.bid < limit)
      ) {
        throw new PaperRiskRejectedError(
          'LIMIT_NOT_REACHED',
          'The server quote has not reached the limit price',
        );
      }
      const actualFill =
        existing.type === 'limit'
          ? existing.side === 'buy'
            ? Math.min(limit, source.ask)
            : Math.max(limit, source.bid)
          : entryFillPrice(
              existing.side as OrderSide,
              source.bid,
              source.ask,
              this.env.PAPER_SLIPPAGE_PIPS,
              instrument,
            );
      const quantity = numberOrZero(existing.quantity);
      const { risk } = await this.evaluatePlan(
        {
          instrument,
          side: existing.side as OrderSide,
          entry: actualFill,
          stop: numberOrZero(existing.stopPrice),
          target: numberOrZero(existing.targetPrice),
          quantity,
          quote,
          excludeOrderId: orderId,
          projectedDailyCost:
            (this.env.PAPER_COMMISSION_PER_LOT / INSTRUMENTS[instrument].contractSize) * quantity,
          event,
          markQuotes,
        },
        session,
      );
      this.rejectRisk(risk);
      existing.riskDecision = { ...risk, computedAt: this.now().toISOString() };
      const filled = this.buildFill(existing, quote);
      filled.order.lifecycleState = 'complete';
      filled.order.positionId = filled.position.positionId;
      const orderUpdate = { ...filled.order };
      delete orderUpdate._id;
      const updated = unwrapFindOneAndUpdate<Doc>(
        await this.orders.findOneAndUpdate(
          { orderId, status: 'pending' },
          { $set: orderUpdate },
          { returnDocument: 'after', session },
        ),
      );
      if (!updated) throw new AppError(409, 'CONFLICT', 'Pending order changed during fill');
      const position: Doc = { ...filled.position, orderId };
      await this.positions.updateOne(
        { positionId: position.positionId },
        { $setOnInsert: position },
        { upsert: true, session },
      );
      const persisted = await this.positions.findOne(
        { positionId: position.positionId },
        { session },
      );
      return { order: updated, position: persisted ?? position, duplicate: false };
    });
  }

  async modifyPendingOrder(
    orderId: string,
    changes: {
      stopPrice?: number;
      targetPrice?: number;
      quantity?: number;
      notes?: string;
    },
  ): Promise<{ order: Doc; risk: RiskGateResult }> {
    const initial = await this.orders.findOne({ orderId, status: 'pending' });
    if (!initial) throw new AppError(409, 'CONFLICT', 'Order is no longer pending');
    const instrument = initial.instrument as InstrumentSymbol;
    const markQuotes = await this.getQuotes(INSTRUMENT_SYMBOLS);
    const quote = markQuotes.get(instrument) ?? (await this.getQuote(instrument));
    this.requireQuote(quote);
    const event = await this.eventRisk(instrument);
    return withPaperTransaction(this.db, async (session) => {
      const order = await this.orders.findOne({ orderId, status: 'pending' }, { session });
      if (!order) throw new AppError(409, 'CONFLICT', 'Order is no longer pending');
      const entry = numberOrZero(order.requestedLimitPrice ?? order.entryPrice);
      const spec = INSTRUMENTS[instrument];
      const currentQuantity = numberOrZero(order.quantity);
      const quantityLots =
        changes.quantity === undefined
          ? currentQuantity / spec.contractSize
          : roundDownToStep(changes.quantity / spec.contractSize, spec.lotStep);
      const quantity = unitsFromLots(instrument, quantityLots);
      if (changes.quantity !== undefined && Math.abs(changes.quantity - quantity) > 1e-8) {
        throw new PaperRiskRejectedError(
          'INVALID_PLAN',
          'Quantity must be an exact supported lot increment',
        );
      }
      const stopPrice = changes.stopPrice ?? numberOrZero(order.stopPrice);
      const targetPrice = changes.targetPrice ?? numberOrZero(order.targetPrice);
      await this.markToMarket(session, markQuotes);
      const account = await this.getAccountState(session);
      this.assertFreshAccount(account);
      const { risk } = await this.evaluatePlan(
        {
          instrument,
          side: order.side as OrderSide,
          entry,
          stop: stopPrice,
          target: targetPrice,
          quantity,
          quote,
          excludeOrderId: orderId,
          event,
          markQuotes,
          account,
        },
        session,
      );
      this.rejectRisk(risk);
      const update: Doc = {
        ...changes,
        quantity,
        riskAmount: risk.riskAmount,
        riskDecision: { ...risk, computedAt: this.now().toISOString() },
      };
      const updated = unwrapFindOneAndUpdate<Doc>(
        await this.orders.findOneAndUpdate(
          { orderId, status: 'pending' },
          { $set: update },
          { returnDocument: 'after', session },
        ),
      );
      if (!updated) throw new AppError(409, 'CONFLICT', 'Order changed during risk revalidation');
      return { order: updated, risk };
    });
  }

  async cancelPendingOrder(orderId: string): Promise<Doc> {
    return withPaperTransaction(this.db, async (session) => {
      const order = await this.orders.findOne({ orderId }, { session });
      if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
      if (order.status === 'cancelled') return order;
      if (order.status !== 'pending')
        throw new AppError(409, 'CONFLICT', 'Order is no longer pending');
      const cancelled = unwrapFindOneAndUpdate<Doc>(
        await this.orders.findOneAndUpdate(
          { orderId, status: 'pending' },
          {
            $set: {
              status: 'cancelled',
              lifecycleState: 'cancelled',
              closedAt: this.now().toISOString(),
            },
          },
          { returnDocument: 'after', session },
        ),
      );
      if (!cancelled) throw new AppError(409, 'CONFLICT', 'Order changed during cancellation');
      return cancelled;
    });
  }

  async markToMarket(
    session?: ClientSession,
    suppliedQuotes?: Map<InstrumentSymbol, QuoteContext>,
  ): Promise<{ positions: Doc[]; unrealizedPnL: number }> {
    const open = await this.positions.find({ status: 'open' }, { session }).toArray();
    const instruments = [
      ...new Set(open.map((position) => position.instrument as InstrumentSymbol)),
    ];
    const quoteMap = suppliedQuotes ?? (await this.getQuotes(instruments));
    return this.updateMarks(open, quoteMap, session);
  }

  private async updateMarks(
    open: Doc[],
    quoteMap: Map<InstrumentSymbol, QuoteContext>,
    session?: ClientSession,
  ): Promise<{
    positions: Doc[];
    unrealizedPnL: number;
  }> {
    let total = 0;
    const marked: Doc[] = [];
    for (const position of open) {
      const instrument = position.instrument as InstrumentSymbol;
      const quote = quoteMap.get(instrument);
      const side = position.side as OrderSide;
      const price = quote ? (side === 'buy' ? quote.bid : quote.ask) : null;
      const currentPrice =
        price ??
        (typeof position.currentPrice === 'number'
          ? position.currentPrice
          : numberOrZero(position.entryPrice));
      const pnl = calculateUnrealizedPnl(
        side,
        numberOrZero(position.entryPrice),
        currentPrice,
        numberOrZero(position.quantity),
      );
      position.currentPrice = currentPrice;
      position.unrealizedPnL = pnl.pnl;
      position.unrealizedPnLPct = pnl.pct;
      const valuationStale = price === null;
      position.valuationStale = valuationStale;
      position.valuationObservedAt = quote?.quotedAt ?? position.valuationObservedAt ?? null;
      position.valuationReason = valuationStale
        ? (quote?.rejectionReason ?? 'Server quote unavailable')
        : null;
      const update = await this.positions.updateOne(
        { positionId: position.positionId, status: 'open' },
        {
          $set: {
            currentPrice,
            unrealizedPnL: pnl.pnl,
            unrealizedPnLPct: pnl.pct,
            valuationStale,
            valuationObservedAt: position.valuationObservedAt,
            valuationReason: position.valuationReason,
          },
        },
        { session },
      );
      if (update.matchedCount > 0) {
        total += pnl.pnl;
        marked.push(position);
      }
    }

    return { positions: marked, unrealizedPnL: round(total) };
  }

  async evaluateTriggers(): Promise<{
    evaluated: number;
    closed: Array<{
      positionId: string;
      instrument: InstrumentSymbol;
      reason: 'stop' | 'target';
      exitPrice: number;
      realizedPnL: number;
    }>;
  }> {
    const open = await this.positions.find({ status: 'open' }).toArray();
    const instruments = [
      ...new Set(open.map((position) => position.instrument as InstrumentSymbol)),
    ];
    const quoteMap = await this.getQuotes(instruments);
    await this.updateMarks(open, quoteMap);
    const closed: Array<{
      positionId: string;
      instrument: InstrumentSymbol;
      reason: 'stop' | 'target';
      exitPrice: number;
      realizedPnL: number;
    }> = [];

    for (const position of open) {
      const instrument = position.instrument as InstrumentSymbol;
      const quote = quoteMap.get(instrument);
      if (!quote || quote.bid === null || quote.ask === null) continue;
      const side = position.side as OrderSide;
      const stop = numberOrZero(position.stopPrice);
      const target = numberOrZero(position.targetPrice);
      let reason: 'stop' | 'target' | null = null;
      if (side === 'buy') {
        if (quote.bid <= stop) reason = 'stop';
        else if (quote.bid >= target) reason = 'target';
      } else if (quote.ask >= stop) {
        reason = 'stop';
      } else if (quote.ask <= target) {
        reason = 'target';
      }
      if (!reason) continue;

      const result = await this.closeAtQuote(position, quote, reason);
      if (result.newlyClosed) {
        closed.push({
          positionId: result.trade.positionId as string,
          instrument,
          reason,
          exitPrice: result.trade.exitPrice as number,
          realizedPnL: result.trade.realizedPnL as number,
        });
      }
    }

    return { evaluated: open.length, closed };
  }

  async closePosition(
    positionId: string,
    options: { reason: 'manual' | 'stop' | 'target' },
  ): Promise<{ position: Doc; trade: Doc } | null> {
    const position = await this.positions.findOne({ positionId });
    if (!position) throw new Error('NOT_FOUND');
    if (position.status === 'closed') {
      const trade = await this.trades.findOne({ positionId });
      if (trade) return { position, trade };
      throw new AppError(503, 'LIFECYCLE_INCOMPLETE', 'Closed position is missing its trade');
    }
    if (position.status !== 'open')
      throw new AppError(409, 'CONFLICT', 'Position is already closing');

    const { position: closedPosition, trade } = await this.closeAtQuote(
      position,
      await this.getQuote(position.instrument as InstrumentSymbol),
      options.reason,
    );
    return { position: closedPosition, trade };
  }

  private async closeAtQuote(
    position: Doc,
    context: QuoteContext,
    reason: 'manual' | 'stop' | 'target',
  ): Promise<{ position: Doc; trade: Doc; newlyClosed: boolean }> {
    const positionId = String(position.positionId);
    return withPaperTransaction(this.db, async (session) => {
      const current = await this.positions.findOne({ positionId }, { session });
      if (!current) throw new Error('NOT_FOUND');
      if (current.status === 'closed') {
        const previousTrade = await this.trades.findOne({ positionId }, { session });
        if (previousTrade) return { position: current, trade: previousTrade, newlyClosed: false };
        throw new AppError(503, 'LIFECYCLE_INCOMPLETE', 'Closed position is missing its trade');
      }
      if (current.status !== 'open')
        throw new AppError(409, 'CONFLICT', 'Position is already closing');
      const source = this.requireQuote(context);
      const instrument = current.instrument as InstrumentSymbol;
      const side = current.side as OrderSide;
      const closePrice = exitFillPrice(
        side,
        source.bid,
        source.ask,
        this.env.PAPER_SLIPPAGE_PIPS,
        instrument,
      );

      const quantity = numberOrZero(current.quantity);
      const exitCosts = calculateFillCosts(instrument, quantity, {
        commissionPerLot:
          typeof current.exitCommissionPerLot === 'number'
            ? current.exitCommissionPerLot
            : this.env.PAPER_COMMISSION_PER_LOT,
        slippagePips: this.env.PAPER_SLIPPAGE_PIPS,
      });
      const pnl = calculateClosedPnl({
        instrument,
        side,
        entryPrice: numberOrZero(current.entryPrice),
        exitPrice: closePrice,
        stopPrice: numberOrZero(current.initialStopPrice ?? current.stopPrice),
        quantityUnits: quantity,
        entryCosts: entryCommission(current),
        exitCosts: exitCosts.total,
        initialRiskAmount:
          typeof current.initialRiskAmount === 'number' ? current.initialRiskAmount : undefined,
      });

      const closedAt = this.now().toISOString();
      const updateResult = await this.positions.findOneAndUpdate(
        { positionId, status: 'open' },
        {
          $set: {
            status: 'closed',
            lifecycleState: 'closed',
            currentPrice: closePrice,
            closedAt,
            unrealizedPnL: 0,
            unrealizedPnLPct: 0,
            exitCosts: exitCosts.total,
          },
        },
        { returnDocument: 'after', session },
      );
      const updatedPosition = unwrapFindOneAndUpdate<Doc>(updateResult);
      if (!updatedPosition) throw new AppError(409, 'CONFLICT', 'Position changed during closure');

      await this.orders.updateOne(
        { orderId: current.orderId },
        { $set: { status: 'closed', lifecycleState: 'closed', closePrice, closedAt } },
        { session },
      );

      const order = await this.orders.findOne({ orderId: current.orderId }, { session });
      const tradeId = `trade_${positionId}`;
      const trade: Doc = {
        id: tradeId,
        tradeId,
        orderId: current.orderId,
        positionId,
        instrument,
        side,
        entryPrice: numberOrZero(current.entryPrice),
        exitPrice: closePrice,
        quantity,
        lots: numberOrZero(current.lots),
        accountingVersion:
          current.accountingVersion === ACCOUNTING_VERSION ? ACCOUNTING_VERSION : 1,
        entryCommission: entryCommission(current),
        exitCommission: exitCosts.commission,
        slippage: round(numberOrZero(current.slippage) + exitCosts.slippage),
        initialRiskAmount: current.initialRiskAmount ?? pnlRiskAmount(current),
        exitQuote: source,
        grossPnL: pnl.grossPnL,
        costs: pnl.costs,
        realizedPnL: pnl.netPnL,
        pnLPct: pnl.pnlPct,
        rMultiple: pnl.rMultiple,
        realizedPnLPct: pnl.pnlPct,
        openedAt: String(current.openedAt ?? order?.createdAt ?? closedAt),
        duration: formatDuration(
          Date.parse(closedAt) - Date.parse(String(current.openedAt ?? closedAt)),
        ),
        createdAt: order?.createdAt ?? current.openedAt ?? closedAt,
        closedAt,
        closeReason: reason,
        notes: '',
      };
      await this.trades.updateOne(
        { positionId },
        { $setOnInsert: trade },
        { upsert: true, session },
      );
      const persistedTrade = await this.trades.findOne({ positionId }, { session });

      return { position: updatedPosition, trade: persistedTrade ?? trade, newlyClosed: true };
    });
  }

  async analytics(): Promise<{
    totalTrades: number;
    openTrades: number;
    closedTrades: number;
    winRate: number;
    profitFactor: number | null;
    expectancy: number;
    maxDD: number;
    totalRealizedPnL: number;
    accountBalance: number;
    averageR: number | null;
    totalR: number | null;
    averageWin: number;
    averageLoss: number;
    wins: number;
    losses: number;
    breakeven: number;
    equity: number;
    legacyTrades: number;
  }> {
    const [trades, openPositions, account] = await Promise.all([
      this.trades.find({}).sort({ closedAt: 1 }).toArray(),
      this.positions.find({ status: 'open' }).toArray(),
      this.getAccountState(),
    ]);

    const metrics = computePerformanceMetrics(
      trades.map((trade) => ({
        pnl: numberOrZero(trade.realizedPnL),
        rMultiple: typeof trade.rMultiple === 'number' ? trade.rMultiple : null,
      })),
      this.env.PAPER_STARTING_BALANCE,
    );

    return {
      totalTrades: trades.length,
      openTrades: openPositions.length,
      closedTrades: trades.length,
      winRate: metrics.winRate,
      profitFactor: metrics.profitFactor,
      expectancy: metrics.expectancy,
      maxDD: metrics.maxDrawdownPct,
      totalRealizedPnL: metrics.netPnl,
      accountBalance: account.balance,
      equity: account.equity,
      averageR: metrics.averageR,
      totalR: metrics.totalR,
      averageWin: metrics.averageWin,
      averageLoss: metrics.averageLoss,
      wins: metrics.wins,
      losses: metrics.losses,
      breakeven: metrics.breakeven,
      legacyTrades: trades.filter((trade) => trade.accountingVersion !== ACCOUNTING_VERSION).length,
    };
  }
}

function entryCommission(position: Doc): number {
  // Legacy entryCosts included slippage that is already in entryPrice.
  return numberOrZero(position.entryCommission ?? position.commission);
}

function pnlRiskAmount(position: Doc): number {
  return round(
    Math.abs(
      numberOrZero(position.entryPrice) -
        numberOrZero(position.initialStopPrice ?? position.stopPrice),
    ) * numberOrZero(position.quantity),
  );
}

function formatDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return '0m';
  const minutes = Math.floor(milliseconds / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function unwrapFindOneAndUpdate<T>(result: unknown): T | null {
  if (!result) return null;
  const maybe = result as { value?: T };
  if (maybe.value !== undefined) return maybe.value;
  return result as T;
}

function emptyRisk(): RiskGateResult {
  return {
    approved: true,
    code: null,
    reasons: [],
    warnings: [],
    checks: [],
    riskAmount: 0,
    riskPct: 0,
    rewardRisk: 0,
    notionalUSD: 0,
    leverage: 0,
    stopDistance: 0,
    targetDistance: 0,
    quantityLots: 0,
  };
}
