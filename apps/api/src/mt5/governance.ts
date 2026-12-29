import {
  governancePolicy,
  governanceResponseSchema,
  governanceStateSchema,
  shadowRiskPolicy,
  type GovernanceState,
  type GovernanceBlock,
  type GovernanceResponse,
} from '@atc/shared';
import type { CalendarService } from '@atc/economic-calendar';
import type { Db } from 'mongodb';
import { NotFoundError } from '../errors.js';
import { newsGate } from './atc001.js';
import type { Observer } from './journal.js';
import { reconcile, type Deal } from './reconcile.js';
import {
  advanceGovernance,
  inResearchSession,
  lossEvidence,
  type LossEvidence,
} from './governance-model.js';

type GovernanceRecord = { _id: string; ownerId: string; revision: number; state: GovernanceState };
const within = (time: number, now: number, limit: number) =>
  Number.isFinite(time) && time <= now && now - time <= limit;
const money = /^-?\d{1,16}\.\d{8}$/;

export async function evaluateGovernance(
  db: Db,
  ownerId: string,
  deviceId: string,
  calendar: Pick<CalendarService, 'getCalendar'>,
  minutes: number,
  now = Date.now(),
): Promise<GovernanceResponse> {
  const devices = db.collection<Observer>('mt5_devices');
  const books = db.collection<GovernanceRecord>('mt5_shadow_governance');
  const blocks = new Set<GovernanceBlock>(['pending-orders-unverified']);
  let prior: GovernanceState | null = null;
  let evidence: GovernanceResponse['evidence'] = null;
  const response = () =>
    governanceResponseSchema.parse({
      policy: governancePolicy.version,
      executionAllowed: false,
      localExecutorEnforced: false,
      dailyPnlVerified: false,
      pendingOrdersVerified: false,
      checkedAtUtc: new Date(now).toISOString(),
      locks: prior?.locks ?? [],
      blocks: [...blocks],
      evidence,
    });
  let d: Observer | null;
  try {
    d = await devices.findOne({ _id: deviceId, ownerId });
  } catch {
    blocks.add('storage-unavailable');
    return response();
  }
  if (!d) throw new NotFoundError();
  const j = d.journal;
  if (j && /^[a-f0-9]{64}$/.test(j.key)) {
    try {
      const stored = await books.findOne({ _id: j.key, ownerId });
      prior = stored ? governanceStateSchema.parse(stored.state) : null;
      if (stored && stored.revision !== prior?.revision) throw new Error('Invalid revision');
    } catch {
      blocks.add('storage-unavailable');
      return response();
    }
  }
  if (!inResearchSession(now)) blocks.add('outside-session');
  const feed = await calendar.getCalendar({ limit: 500 }).catch(() => null);
  const news = newsGate(feed, now / 1000, minutes)(now / 1000);
  if (news) blocks.add(news === 'USD news blackout' ? 'usd-news' : 'calendar-unavailable');
  if (
    !d.verifier ||
    !d.stream ||
    !d.last?.connected ||
    !d.quote ||
    d.quote.time === null ||
    !within(d.last.received, now, shadowRiskPolicy.maxQuoteAgeMs) ||
    !within(d.last.observed, now, shadowRiskPolicy.maxQuoteAgeMs) ||
    !within(d.quote.time, now, shadowRiskPolicy.maxQuoteAgeMs)
  ) {
    blocks.add('observer-unavailable');
    return response();
  }
  const observed = Date.parse(j?.snapshot.observedAtUtc ?? '');
  const received = Date.parse(j?.received ?? '');
  if (
    !j ||
    !/^[a-f0-9]{64}$/.test(j.key) ||
    j.generation !== d.generation ||
    !within(observed, now, shadowRiskPolicy.maxJournalAgeMs) ||
    !within(received, now, shadowRiskPolicy.maxJournalAgeMs) ||
    Math.abs(received - observed) > 30000
  ) {
    blocks.add('journal-unavailable');
    return response();
  }
  const a = j.snapshot;
  if (
    !money.test(a.equity) ||
    !money.test(a.margin) ||
    a.margin.startsWith('-') ||
    !Array.isArray(a.positions) ||
    a.positions.length > 64 ||
    a.currency !== d.last.broker?.accountCurrency
  ) {
    blocks.add('account-invalid');
    return response();
  }
  const reservedMargin = /[1-9]/.test(a.margin);
  if (a.positions.length || reservedMargin) blocks.add('exposure-present');
  let loss: LossEvidence | null = null;
  try {
    // Bounded, complete ledger only. Reconcile against the exact journal used for equity.
    if (a.total !== a.through || a.total > 10000) throw new Error('Incomplete or oversized ledger');
    const rows = await db
      .collection<Deal & { account: string }>('mt5_deals')
      .find({ account: j.key })
      .limit(10001)
      .toArray();
    const closed = reconcile(j.key, rows, a);
    loss = lossEvidence(closed);
  } catch {
    blocks.add('ledger-unavailable');
  }
  let next;
  try {
    next = advanceGovernance(
      prior,
      { currency: a.currency, equity: a.equity, observed, digest: j.digest },
      loss,
    );
  } catch {
    blocks.add('snapshot-conflict');
    return response();
  }
  try {
    // Verify identity, generation and snapshot after calendar/ledger I/O.
    const current = await devices.findOne({
      _id: deviceId,
      ownerId,
      verifier: d.verifier,
      generation: d.generation,
      'journal.digest': j.digest,
    });
    if (!current) {
      blocks.add('snapshot-conflict');
      return response();
    }
    const { state } = next;
    // Skip writes on identical state; a later ledger completion can still add a lock.
    const changed =
      !prior || JSON.stringify({ ...state, revision: prior.revision }) !== JSON.stringify(prior);
    if (changed) {
      const replacement: GovernanceRecord = {
        _id: j.key,
        ownerId,
        revision: state.revision,
        state,
      };
      const saved = await books.replaceOne(
        { _id: j.key, ownerId, revision: prior?.revision ?? 0 },
        replacement,
        { upsert: !prior, writeConcern: { w: 'majority' } },
      );
      if (!saved.matchedCount && !saved.upsertedCount) {
        blocks.add('snapshot-conflict');
        return response();
      }
      prior = state;
    }
    if (prior?.cooldownUntilUtc && Date.parse(prior.cooldownUntilUtc) > now) blocks.add('cooldown');
    evidence = {
      currency: a.currency,
      observedAtUtc: next.state.observedAtUtc,
      firstObservedUtc: next.state.firstObservedUtc,
      dailyObservedLossPct: next.dailyObservedLossPct,
      observedDrawdownPct: next.observedDrawdownPct,
      consecutiveLosses: loss?.consecutive ?? null,
      cooldownUntilUtc: prior?.cooldownUntilUtc ?? null,
      positionCount: a.positions.length,
      reservedMargin,
    };
  } catch {
    blocks.add('storage-unavailable');
  }
  return response();
}
