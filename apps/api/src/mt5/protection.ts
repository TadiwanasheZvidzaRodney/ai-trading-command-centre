import { protectionEvidenceSchema, shadowRiskPolicy, type ProtectionEvidence } from '@atc/shared';
import type { Db } from 'mongodb';
import { AppError, NotFoundError } from '../errors.js';
import type { Observer } from './journal.js';

const within = (t: number, now: number, max: number) =>
  Number.isFinite(t) && t <= now && now - t <= max;

export async function readProtectionEvidence(
  db: Db,
  ownerId: string,
  deviceId: string,
  now = Date.now(),
): Promise<ProtectionEvidence> {
  let d: Observer | null;
  try {
    d = await db.collection<Observer>('mt5_devices').findOne({ _id: deviceId, ownerId });
  } catch {
    throw new AppError(503, 'PROTECTION_UNAVAILABLE', 'Protection evidence unavailable');
  }
  if (!d) throw new NotFoundError();
  const { last, journal, quote } = d;
  let evidence: ProtectionEvidence['evidence'];
  if (
    !d.verifier ||
    !d.stream ||
    !last?.connected ||
    !quote ||
    quote.time === null ||
    !within(last.received, now, shadowRiskPolicy.maxQuoteAgeMs) ||
    !within(last.observed, now, shadowRiskPolicy.maxQuoteAgeMs) ||
    !within(quote.time, now, shadowRiskPolicy.maxQuoteAgeMs)
  ) {
    evidence = { kind: 'unavailable', reason: 'observer-unavailable' };
  } else {
    const observed = Date.parse(journal?.snapshot.observedAtUtc ?? '');
    const received = Date.parse(journal?.received ?? '');
    if (
      !journal ||
      journal.generation !== d.generation ||
      !within(observed, now, shadowRiskPolicy.maxJournalAgeMs) ||
      !within(received, now, shadowRiskPolicy.maxJournalAgeMs) ||
      Math.abs(received - observed) > 30000
    ) {
      evidence = { kind: 'unavailable', reason: 'journal-unavailable' };
    } else {
      const { positions, margin } = journal.snapshot;
      if (
        !Array.isArray(positions) ||
        positions.length > 64 ||
        typeof margin !== 'string' ||
        !/^\d{1,16}\.\d{8}$/.test(margin)
      ) {
        evidence = { kind: 'unavailable', reason: 'invalid-snapshot' };
      } else {
        evidence = {
          kind: 'reported',
          observedAtUtc: new Date(observed).toISOString(),
          positionCount: positions.length,
          reservedMargin: /[1-9]/.test(margin),
        };
      }
    }
  }
  return protectionEvidenceSchema.parse({
    schema: 'ATC-PROTECTION/1',
    executionAllowed: false,
    brokerProtectionVerified: false,
    pendingOrdersVerified: false,
    shadowReconciled: false,
    checkedAtUtc: new Date(now).toISOString(),
    evidence,
  });
}
