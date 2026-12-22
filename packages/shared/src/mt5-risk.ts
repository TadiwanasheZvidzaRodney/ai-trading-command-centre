import { Decimal } from './money';
import { mt5BrokerSchema, type Mt5Broker } from './mt5';

// Isolate precision from the global paper-account Decimal configuration.
const Exact = Decimal.clone({ precision: 96, rounding: Decimal.ROUND_DOWN });
const amount = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/;
export interface DemoRiskInputs {
  equity: string;
  riskPct: string;
  distance: string;
  commissionPerLot: string;
  slippageTicks: string;
}

type Basis = {
  broker?: Mt5Broker | null;
  fresh: boolean;
  point: string;
  bid: string;
  ask: string;
};

// Local what-if only. Distances start at the executable entry price, so the
// spread affects stop eligibility but must not be charged a second time.
export function previewDemoRisk(basis: Basis, inputs: DemoRiskInputs) {
  const invalid = (message: string) => ({ kind: 'unavailable' as const, message });
  const parsed = mt5BrokerSchema.safeParse(basis.broker);
  if (!basis.fresh || !parsed.success)
    return invalid('A fresh quote and verified specifications are required.');
  const spec = parsed.data;
  const { bid, ask, point } = basis;
  if (
    ![bid, ask, point].every(
      (v) => amount.test(v) && new Exact(v).isPositive() && !new Exact(v).isZero(),
    )
  )
    return invalid('Invalid broker quote.');
  const tick = new Exact(spec.tickSize);
  const spread = new Exact(ask).minus(bid);
  if (
    spread.lt(0) ||
    !tick.mod(point).isZero() ||
    !new Exact(bid).mod(tick).isZero() ||
    !new Exact(ask).mod(tick).isZero()
  )
    return invalid('Invalid price grid.');
  const { equity, riskPct, distance, commissionPerLot, slippageTicks } = inputs;
  if (
    ![equity, riskPct, distance, commissionPerLot].every((v) => amount.test(v)) ||
    !/^(0|[1-9]\d{0,7})$/.test(slippageTicks)
  )
    return invalid('Enter nonnegative decimal amounts and whole slippage ticks.');
  const stop = new Exact(distance);
  if (
    new Exact(equity).lte(0) ||
    new Exact(riskPct).lte(0) ||
    new Exact(riskPct).gt(100) ||
    stop.lte(0)
  )
    return invalid(
      'Use positive equity, a risk percentage up to 100 and a positive stop distance.',
    );
  if (!stop.mod(tick).isZero())
    return invalid('Stop distance must be a multiple of ' + tick.toFixed() + '.');
  const gap = stop.minus(spread);
  if (gap.lte(0) || gap.lt(new Exact(point).mul(spec.stopsLevel)))
    return invalid('Stop must clear the spread and meet the broker stop level.');
  const budget = new Exact(equity).times(riskPct).div(100);
  const perLot = stop
    .div(tick)
    .plus(slippageTicks)
    .times(spec.tickValueLoss)
    .plus(commissionPerLot);
  const minimumLoss = perLot.times(spec.volumeMin);
  const summary = {
    budget: budget.toFixed(),
    minimumLoss: minimumLoss.toFixed(),
    currency: spec.accountCurrency,
  };
  if (minimumLoss.gt(budget)) return { ...summary, kind: 'rejected' as const };
  const step = new Exact(spec.volumeStep);
  const count = budget.divToInt(perLot.times(step));
  const lots = Exact.min(count.mul(step), spec.volumeMax);
  const loss = lots.mul(perLot);
  if (lots.lt(spec.volumeMin) || loss.gt(budget))
    return invalid('Cannot verify a size within budget.');
  return { ...summary, kind: 'estimate' as const, lots: lots.toFixed(), loss: loss.toFixed() };
}
