import {
  governanceDiagnosticsSchema,
  governanceStateSchema,
  shadowRiskPolicy,
  type GovernanceDiagnostics,
} from '@atc/shared';
import type { Db } from 'mongodb';
import { AppError, NotFoundError } from '../errors.js';
import { hashToken } from '../auth/session.js';
import type { Observer } from './journal.js';

const age = (t: number | undefined, now: number) =>
  typeof t === 'number' && Number.isFinite(t) && t <= now ? Math.floor(now - t) : null;
const max = (v: number | null, limit: number) => v !== null && v <= limit;
const sha = /^[a-f0-9]{64}$/;
const cap = 100;

/** Inspect persisted owner-scoped evidence only. Never evaluates governance or writes a notice. */
export async function readGovernanceDiagnostics(
  db: Db,
  ownerId: string,
  deviceId: string,
  now = Date.now(),
): Promise<GovernanceDiagnostics> {
  try {
    const d = await db
      .collection<Observer>('mt5_devices')
      .findOne(
        { _id: deviceId, ownerId },
        { projection: { verifier: 1, generation: 1, stream: 1, last: 1, quote: 1, journal: 1 } },
      );
    if (!d) throw new NotFoundError();
    const heartbeatAgeMs = age(d.last?.received, now);
    const fresh = !!(
      d.verifier &&
      d.stream &&
      d.last?.connected &&
      max(heartbeatAgeMs, shadowRiskPolicy.maxQuoteAgeMs) &&
      max(age(d.last.observed, now), shadowRiskPolicy.maxQuoteAgeMs) &&
      max(age(d.quote?.time ?? undefined, now), shadowRiskPolicy.maxQuoteAgeMs)
    );
    const j = d.journal;
    const journalAgeMs = age(Date.parse(j?.received ?? ''), now);
    const snapshotAge = age(Date.parse(j?.snapshot.observedAtUtc ?? ''), now);
    const currentJournal = !!(
      fresh &&
      j &&
      sha.test(j.key) &&
      j.generation === d.generation &&
      max(journalAgeMs, shadowRiskPolicy.maxJournalAgeMs) &&
      max(snapshotAge, shadowRiskPolicy.maxJournalAgeMs) &&
      journalAgeMs !== null &&
      snapshotAge !== null &&
      Math.abs(journalAgeMs - snapshotAge) <= 30000
    );
    const a = currentJournal ? j?.snapshot : undefined;
    const tickets =
      a &&
      Array.isArray(a.positions) &&
      a.positions.length <= 64 &&
      a.positions.every((p) => typeof p.ticket === 'string')
        ? a.positions.map((p) => p.ticket)
        : null;
    const validWatermarks = !!(
      a &&
      Number.isSafeInteger(a.total) &&
      Number.isSafeInteger(a.through) &&
      a.total >= 0 &&
      a.through >= 0 &&
      a.through <= a.total &&
      a.total <= 10000
    );
    const ledgerDocuments =
      validWatermarks && j
        ? await db
            .collection('mt5_deals')
            .countDocuments({ account: j.key }, { maxTimeMS: 5000, limit: 10001 })
        : null;
    const observer = {
      fresh,
      heartbeatAgeMs,
      currentJournal,
      journalAgeMs,
      ledgerDocuments,
      ledgerComplete:
        a && ledgerDocuments !== null ? a.total === a.through && a.total === ledgerDocuments : null,
      positionCount: tickets?.length ?? null,
      duplicatePositionTickets: tickets ? tickets.length - new Set(tickets).size : null,
      reservedMargin: a && /^\d{1,16}\.\d{8}$/.test(a.margin) ? /[1-9]/.test(a.margin) : null,
    };
    const books = db.collection<{ _id: string; ownerId: string; revision: number; state: unknown }>(
      'mt5_shadow_governance',
    );
    let accountUniqueIndex: GovernanceDiagnostics['governance']['accountUniqueIndex'] =
      'unavailable';
    try {
      const indexes = await books.listIndexes({ maxTimeMS: 5000 }).toArray();
      const index = indexes.find((i) => i.name === '_id_');
      accountUniqueIndex =
        index &&
        Object.keys(index.key).length === 1 &&
        index.key._id === 1 &&
        !index.sparse &&
        !index.partialFilterExpression
          ? 'verified'
          : 'missing';
    } catch (e) {
      if ((e as { code?: number }).code === 26) accountUniqueIndex = 'missing';
    }
    const accountBound = !!(j && sha.test(j.key));
    const record = accountBound
      ? await books.findOne({ _id: j!.key, ownerId }, { maxTimeMS: 5000 })
      : null;
    const parsed = record ? governanceStateSchema.safeParse(record.state) : null;
    const s =
      parsed?.success &&
      parsed.data.revision === record?.revision &&
      new Set(parsed.data.locks).size === parsed.data.locks.length &&
      Date.parse(parsed.data.firstObservedUtc) <= Date.parse(parsed.data.observedAtUtc) &&
      age(Date.parse(parsed.data.observedAtUtc), now) !== null
        ? parsed.data
        : null;
    const governance: GovernanceDiagnostics['governance'] = {
      record: s ? 'observed' : record ? 'invalid' : accountBound ? 'missing' : 'unavailable',
      accountUniqueIndex,
      revision: s?.revision ?? null,
      observedAtUtc: s?.observedAtUtc ?? null,
      firstObservedUtc: s?.firstObservedUtc ?? null,
      sampleAgeMs: age(Date.parse(s?.observedAtUtc ?? ''), now),
      locks: s?.locks ?? [],
      cooldownUntilUtc: s?.cooldownUntilUtc ?? null,
    };
    const keys = (s?.locks ?? []).map((lock) => 'shadow/' + deviceId + '/' + lock);
    if (s?.cooldownUntilUtc && Date.parse(s.cooldownUntilUtc) > now)
      keys.push('shadow/' + deviceId + '/cooldown/' + s.cooldownUntilUtc);
    const expectedIds = keys.map((key) => hashToken(JSON.stringify([ownerId, 'risk', key])));
    const targets = await db
      .collection<{ _id: string; ownerId: string }>('mt5_push_devices')
      .find({ ownerId }, { projection: { _id: 1 }, maxTimeMS: 5000 })
      .limit(cap + 1)
      .toArray();
    const targetCount = Math.min(targets.length, cap);
    const items = expectedIds.length
      ? await db
          .collection<{ _id: string; ownerId: string }>('mt5_notifications')
          .find(
            { _id: { $in: expectedIds }, ownerId, category: 'risk' },
            { projection: { _id: 1 }, maxTimeMS: 5000 },
          )
          .toArray()
      : [];
    const receiptIds = items.flatMap((i) =>
      targets.slice(0, cap).map((t) => hashToken(t._id + i._id)),
    );
    const receipts = receiptIds.length
      ? await db
          .collection<{ _id: string; done?: boolean; attempts: number }>('mt5_push_receipts')
          .find(
            { _id: { $in: receiptIds } },
            { projection: { done: 1, attempts: 1 }, maxTimeMS: 5000 },
          )
          .toArray()
      : [];
    const notifications: GovernanceDiagnostics['notifications'] = {
      scopedExpected: expectedIds.length,
      matchingNotices: items.length,
      pushTargets: targetCount,
      matchingReceipts: receipts.length,
      acceptedReceipts: receipts.filter((r) => r.done === true).length,
      attemptCapRespected: receipts.length
        ? receipts.every((r) => Number.isInteger(r.attempts) && r.attempts >= 0 && r.attempts <= 3)
        : null,
      status:
        targets.length > cap
          ? 'incomplete'
          : !expectedIds.length
            ? 'unexercised'
            : receipts.some((r) => r.done === true)
              ? 'observed'
              : 'not-observed',
    };
    return governanceDiagnosticsSchema.parse({
      schema: 'ATC-GOVERNANCE-DIAGNOSTICS/1',
      checkedAtUtc: new Date(now).toISOString(),
      readOnly: true,
      executionAllowed: false,
      observer,
      governance,
      notifications,
      brokerProtectionVerified: false,
      localEnforcementVerified: false,
      dailyPnlVerified: false,
    });
  } catch (e) {
    if (e instanceof NotFoundError) throw e;
    throw new AppError(
      503,
      'GOVERNANCE_DIAGNOSTICS_UNAVAILABLE',
      'Governance diagnostics unavailable',
    );
  }
}
