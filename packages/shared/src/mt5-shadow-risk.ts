import { z } from 'zod';
import { Decimal } from './money';
import { mt5BrokerSchema, type Mt5Broker } from './mt5';
import { previewDemoRisk } from './mt5-risk';

const Exact = Decimal.clone({ precision: 96, rounding: Decimal.ROUND_DOWN });
const amount = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/);
const positive = amount.refine((v) => /[1-9]/.test(v));
export const shadowRiskPolicy = {
  version: 'ATC-SHADOW-RISK/1',
  maxRiskPct: '1',
  maxSpreadTicks: 50,
  maxQuoteAgeMs: 15000,
  maxJournalAgeMs: 60000,
} as const;
export const shadowRiskRequest = z.strictObject({
  riskPct: positive.refine(
    (v) => Number(v) <= Number(shadowRiskPolicy.maxRiskPct),
    'Research cap is 1%',
  ),
  stopPrice: positive,
  roundTripCostsPerLot: amount,
  adverseSlippageTicks: z.string().regex(/^(?:0|[1-9]\d{0,3}|10000)$/),
});
export type ShadowRiskRequest = z.infer<typeof shadowRiskRequest>;
const unavailableCode = z.enum([
  'quote-unavailable',
  'journal-unavailable',
  'currency-mismatch',
  'existing-exposure',
  'invalid-account',
  'invalid-broker',
  'spread-limit',
  'invalid-stop',
  'calculation',
]);
const decimalOutput = z
  .string()
  .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/)
  .max(160);
const details = {
  accountCurrency: z.string().regex(/^[A-Z0-9]{3,12}$/),
  capital: decimalOutput,
  freeMargin: decimalOutput,
  entry: decimalOutput,
  stop: decimalOutput,
  spreadTicks: decimalOutput,
  budget: decimalOutput,
  minimumLoss: decimalOutput,
};
export const shadowRiskResult = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('unavailable'),
    code: unavailableCode,
    message: z.string().max(200),
  }),
  z.strictObject({ kind: z.literal('rejected'), ...details }),
  z.strictObject({
    kind: z.literal('estimate'),
    ...details,
    lots: decimalOutput,
    loss: decimalOutput,
  }),
]);
export const shadowRiskResponse = z
  .strictObject({
    policy: z.literal(shadowRiskPolicy.version),
    side: z.literal('long'),
    executionAllowed: z.literal(false),
    costsVerified: z.literal(false),
    marginVerified: z.literal(false),
    pendingOrdersVerified: z.literal(false),
    dailyLossVerified: z.literal(false),
    checkedAtUtc: z.iso.datetime(),
    quoteAtUtc: z.iso.datetime().nullable(),
    accountAtUtc: z.iso.datetime().nullable(),
    assumptions: shadowRiskRequest,
    result: shadowRiskResult,
  })
  .superRefine((v, ctx) => {
    if (v.result.kind === 'unavailable') return;
    const checked = Date.parse(v.checkedAtUtc);
    const quote = Date.parse(v.quoteAtUtc ?? '');
    const account = Date.parse(v.accountAtUtc ?? '');
    if (
      !Number.isFinite(quote) ||
      !Number.isFinite(account) ||
      quote > checked ||
      account > checked ||
      checked - quote > shadowRiskPolicy.maxQuoteAgeMs ||
      checked - account > shadowRiskPolicy.maxJournalAgeMs
    )
      ctx.addIssue({
        code: 'custom',
        path: ['result'],
        message: 'Estimate requires fresh snapshot timestamps',
      });
  });
export type ShadowRiskResult = z.infer<typeof shadowRiskResult>;
export type ShadowRiskResponse = z.infer<typeof shadowRiskResponse>;
export const shadowRiskUnavailable = (
  code: z.infer<typeof unavailableCode>,
  message: string,
): ShadowRiskResult => ({ kind: 'unavailable', code, message });
type Basis = {
  broker: Mt5Broker | null;
  point: string;
  bid: string;
  ask: string;
  accountCurrency: string;
  balance: string;
  equity: string;
  freeMargin: string;
  margin: string;
  positionCount: number;
};

export function calculateShadowRisk(basis: Basis, input: ShadowRiskRequest): ShadowRiskResult {
  const parsed = shadowRiskRequest.safeParse(input);
  if (!parsed.success) return shadowRiskUnavailable('calculation', 'Invalid research assumptions.');
  const spec = mt5BrokerSchema.safeParse(basis.broker);
  if (!spec.success)
    return shadowRiskUnavailable('invalid-broker', 'Broker specifications unavailable.');
  const b = spec.data;
  if (b.accountCurrency !== basis.accountCurrency)
    return shadowRiskUnavailable('currency-mismatch', 'Account and broker currencies disagree.');
  if (
    ![basis.balance, basis.equity, basis.freeMargin, basis.margin].every(
      (v) => amount.safeParse(v).success,
    ) ||
    !Number.isSafeInteger(basis.positionCount) ||
    basis.positionCount < 0
  )
    return shadowRiskUnavailable('invalid-account', 'Account snapshot contains invalid amounts.');
  if (basis.positionCount !== 0 || !new Exact(basis.margin).isZero())
    return shadowRiskUnavailable(
      'existing-exposure',
      'Existing positions or reserved margin block this single-position preview.',
    );
  const capital = Exact.min(basis.balance, basis.equity);
  if (!capital.gt(0) || !new Exact(basis.freeMargin).gt(0))
    return shadowRiskUnavailable(
      'invalid-account',
      'Positive account capital and reported free margin are required.',
    );
  if (![basis.bid, basis.ask, basis.point].every((v) => positive.safeParse(v).success))
    return shadowRiskUnavailable('quote-unavailable', 'Invalid broker quote.');
  const tick = new Exact(b.tickSize),
    bid = new Exact(basis.bid),
    ask = new Exact(basis.ask),
    point = new Exact(basis.point);
  if (
    !tick.mod(point).isZero() ||
    !bid.mod(tick).isZero() ||
    !ask.mod(tick).isZero() ||
    ask.lt(bid)
  )
    return shadowRiskUnavailable('invalid-broker', 'Broker price grid is inconsistent.');
  const spread = ask.minus(bid).div(tick);
  if (spread.gt(shadowRiskPolicy.maxSpreadTicks))
    return shadowRiskUnavailable('spread-limit', 'Spread exceeds the research limit of 50 ticks.');
  const stop = new Exact(input.stopPrice),
    distance = ask.minus(stop);
  // For a hypothetical long, the stop is measured against Bid. Take the
  // stricter of stop and freeze distances; this does not prove broker acceptance.
  const gap = bid.minus(stop);
  if (
    !stop.mod(tick).isZero() ||
    !gap.gt(0) ||
    gap.lt(point.mul(Math.max(b.stopsLevel, b.freezeLevel)))
  )
    return shadowRiskUnavailable(
      'invalid-stop',
      'Stop must be on the tick grid below Bid and clear stop/freeze distances.',
    );
  const preview = previewDemoRisk(
    { broker: b, fresh: true, point: basis.point, bid: basis.bid, ask: basis.ask },
    {
      equity: capital.toFixed(),
      riskPct: input.riskPct,
      distance: distance.toFixed(),
      commissionPerLot: input.roundTripCostsPerLot,
      slippageTicks: input.adverseSlippageTicks,
    },
  );
  if (preview.kind === 'unavailable') return shadowRiskUnavailable('calculation', preview.message);
  const summary = {
    accountCurrency: b.accountCurrency,
    capital: capital.toFixed(),
    freeMargin: new Exact(basis.freeMargin).toFixed(),
    entry: ask.toFixed(),
    stop: stop.toFixed(),
    spreadTicks: spread.toFixed(),
    budget: preview.budget,
    minimumLoss: preview.minimumLoss,
  };
  return preview.kind === 'rejected'
    ? { kind: 'rejected', ...summary }
    : { kind: 'estimate', ...summary, lots: preview.lots, loss: preview.loss };
}
