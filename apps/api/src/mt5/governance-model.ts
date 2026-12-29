import {
  governancePolicy,
  governanceStateSchema,
  type GovernanceState,
  type HardLock,
  type GovernanceResponse,
} from '@atc/shared';

const money = /^-?\d{1,16}\.\d{8}$/;
const units = (value: string) => BigInt(value.replace('.', ''));
const pct = (base: bigint, value: bigint) => {
  if (base <= 0n) return null;
  const n = value >= base ? 0n : ((base - value) * 10000n) / base;
  const digits = n.toString().padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
};
const breached = (base: bigint, value: bigint, limit: number) =>
  base > 0n && (base - value) * 100n >= base * BigInt(limit);
export const catDay = (time: number) => new Date(time + 7200000).toISOString().slice(0, 10);
// DST-aware, provisional research windows: 08:00–11:00 London or New York local weekdays.
export function inResearchSession(now: number) {
  return ['Europe/London', 'America/New_York'].some((zone) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const part = (name: string) => parts.find((x) => x.type === name)?.value;
    const minute = Number(part('hour')) * 60 + Number(part('minute'));
    return (
      ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(part('weekday') ?? '') &&
      minute >= 480 &&
      minute < 660
    );
  });
}
export type LossEvidence = { consecutive: number; latestLossId: string | null };
export type GovernanceSample = {
  currency: string;
  equity: string;
  observed: number;
  digest: string;
};
// A new loss is timed at first observation, not a potentially ambiguous broker wall-clock timestamp.
// Zero net breaks the consecutive loss streak. Partial closes are not independent trades.
export function lossEvidence(trades: { id: string; net: string }[]): LossEvidence {
  let consecutive = 0;
  for (const t of trades) {
    if (!money.test(t.net) || !/^[a-f0-9]{64}$/.test(t.id)) throw new Error('Invalid closed trade');
    consecutive = units(t.net) < 0n ? consecutive + 1 : 0;
  }
  const last = [...trades].reverse().find((t) => units(t.net) < 0n);
  return { consecutive, latestLossId: last?.id ?? null };
}
export function advanceGovernance(
  prior: GovernanceState | null,
  sample: GovernanceSample,
  loss: LossEvidence | null,
) {
  if (
    !money.test(sample.equity) ||
    !Number.isSafeInteger(sample.observed) ||
    !/^[A-Z0-9]{3,12}$/.test(sample.currency) ||
    !/^[a-f0-9]{64}$/.test(sample.digest)
  )
    throw new Error('Invalid sample');
  const observedAtUtc = new Date(sample.observed).toISOString();
  if (
    prior &&
    (prior.currency !== sample.currency ||
      sample.observed < Date.parse(prior.observedAtUtc) ||
      (sample.observed === Date.parse(prior.observedAtUtc) && prior.digest !== sample.digest))
  )
    throw new Error('Conflicting sample');
  const day = catDay(sample.observed);
  const newDay = !prior || prior.day !== day;
  const baseline = newDay ? sample.equity : prior.sessionBaseline;
  const peak = !prior || units(sample.equity) > units(prior.peak) ? sample.equity : prior.peak;
  const equity = units(sample.equity);
  const locks = new Set<HardLock>(prior?.locks);
  if (equity <= 0n) locks.add('equity-depleted');
  if (breached(units(baseline), equity, governancePolicy.dailyObservedLossPct))
    locks.add('daily-observed-loss');
  if (breached(units(peak), equity, governancePolicy.observedDrawdownPct))
    locks.add('observed-drawdown');
  if (loss && loss.consecutive >= governancePolicy.maxConsecutiveLosses) locks.add('loss-streak');
  const newLoss = !!loss?.latestLossId && loss.latestLossId !== prior?.lastLossId;
  const state = governanceStateSchema.parse({
    version: governancePolicy.version,
    revision: (prior?.revision ?? 0) + 1,
    currency: sample.currency,
    day,
    firstObservedUtc: newDay ? observedAtUtc : prior.firstObservedUtc,
    sessionBaseline: baseline,
    peak,
    equity: sample.equity,
    observedAtUtc,
    digest: sample.digest,
    locks: [...locks],
    lastLossId: loss?.latestLossId ?? prior?.lastLossId ?? null,
    cooldownUntilUtc: newLoss
      ? new Date(sample.observed + governancePolicy.cooldownMinutes * 60000).toISOString()
      : (prior?.cooldownUntilUtc ?? null),
  });
  return {
    state,
    dailyObservedLossPct: pct(units(baseline), equity),
    observedDrawdownPct: pct(units(peak), equity),
  };
}

// Stable notice keys: repeated evaluations update the same notice, not new pushes.
export function governanceNotices(deviceId: string, result: GovernanceResponse) {
  const rows = result.locks.map((lock) => ({
    key: 'shadow/' + deviceId + '/' + lock,
    title: 'Shadow governance lock',
    detail: lock.replaceAll('-', ' '),
  }));
  if (result.blocks.includes('cooldown') && result.evidence?.cooldownUntilUtc)
    rows.push({
      key: 'shadow/' + deviceId + '/cooldown/' + result.evidence.cooldownUntilUtc,
      title: 'Shadow cooldown active',
      detail: 'Recent observed closed loss',
    });
  return rows;
}
