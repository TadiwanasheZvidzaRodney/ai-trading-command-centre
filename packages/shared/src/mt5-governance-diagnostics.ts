import { z } from 'zod';
import { hardLocks } from './mt5-governance';

const count = z.int().nonnegative();
const utc = z.iso.datetime();
export const governanceDiagnosticsSchema = z.strictObject({
  schema: z.literal('ATC-GOVERNANCE-DIAGNOSTICS/1'),
  checkedAtUtc: utc,
  readOnly: z.literal(true),
  executionAllowed: z.literal(false),
  observer: z.strictObject({
    fresh: z.boolean(),
    heartbeatAgeMs: count.nullable(),
    currentJournal: z.boolean(),
    journalAgeMs: count.nullable(),
    ledgerDocuments: count.nullable(),
    ledgerComplete: z.boolean().nullable(),
    positionCount: count.nullable(),
    duplicatePositionTickets: count.nullable(),
    reservedMargin: z.boolean().nullable(),
  }),
  governance: z.strictObject({
    record: z.enum(['unavailable', 'missing', 'invalid', 'observed']),
    accountUniqueIndex: z.enum(['verified', 'missing', 'unavailable']),
    revision: z.int().positive().nullable(),
    observedAtUtc: utc.nullable(),
    firstObservedUtc: utc.nullable(),
    sampleAgeMs: count.nullable(),
    locks: z.array(z.enum(hardLocks)).max(hardLocks.length),
    cooldownUntilUtc: utc.nullable(),
  }),
  notifications: z.strictObject({
    scopedExpected: count,
    matchingNotices: count,
    pushTargets: count,
    matchingReceipts: count,
    acceptedReceipts: count,
    attemptCapRespected: z.boolean().nullable(),
    status: z.enum(['unexercised', 'not-observed', 'observed', 'incomplete']),
  }),
  brokerProtectionVerified: z.literal(false),
  localEnforcementVerified: z.literal(false),
  dailyPnlVerified: z.literal(false),
});
export type GovernanceDiagnostics = z.infer<typeof governanceDiagnosticsSchema>;
