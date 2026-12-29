import { z } from 'zod';

// Provisional shadow research limits, not trading recommendations.
export const governancePolicy = {
  version: 'ATC-GOVERNANCE/1',
  dailyObservedLossPct: 2,
  observedDrawdownPct: 5,
  maxConsecutiveLosses: 3,
  cooldownMinutes: 30,
} as const;
export const hardLocks = [
  'daily-observed-loss',
  'observed-drawdown',
  'loss-streak',
  'equity-depleted',
] as const;
export const governanceBlocks = [
  'observer-unavailable',
  'journal-unavailable',
  'account-invalid',
  'ledger-unavailable',
  'outside-session',
  'calendar-unavailable',
  'usd-news',
  'exposure-present',
  'cooldown',
  'storage-unavailable',
  'snapshot-conflict',
  'pending-orders-unverified',
] as const;
const money = z.string().regex(/^-?\d{1,16}\.\d{8}$/);
const pct = z.string().regex(/^\d{1,32}\.\d{2}$/);
export const governanceStateSchema = z.strictObject({
  version: z.literal(governancePolicy.version),
  revision: z.int().positive(),
  currency: z.string().regex(/^[A-Z0-9]{3,12}$/),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  firstObservedUtc: z.iso.datetime(),
  sessionBaseline: money,
  peak: money,
  equity: money,
  observedAtUtc: z.iso.datetime(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  locks: z.array(z.enum(hardLocks)).max(hardLocks.length),
  lastLossId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  cooldownUntilUtc: z.iso.datetime().nullable(),
});
export type GovernanceState = z.infer<typeof governanceStateSchema>;
export type GovernanceBlock = (typeof governanceBlocks)[number];
export type HardLock = (typeof hardLocks)[number];
export const governanceResponseSchema = z.strictObject({
  policy: z.literal(governancePolicy.version),
  executionAllowed: z.literal(false),
  localExecutorEnforced: z.literal(false),
  dailyPnlVerified: z.literal(false),
  pendingOrdersVerified: z.literal(false),
  checkedAtUtc: z.iso.datetime(),
  locks: z.array(z.enum(hardLocks)).max(hardLocks.length),
  blocks: z.array(z.enum(governanceBlocks)).max(governanceBlocks.length),
  evidence: z
    .strictObject({
      currency: z.string().regex(/^[A-Z0-9]{3,12}$/),
      observedAtUtc: z.iso.datetime(),
      firstObservedUtc: z.iso.datetime(),
      dailyObservedLossPct: pct.nullable(),
      observedDrawdownPct: pct.nullable(),
      consecutiveLosses: z.int().nonnegative().nullable(),
      cooldownUntilUtc: z.iso.datetime().nullable(),
      positionCount: z.int().min(0).max(64),
      reservedMargin: z.boolean(),
    })
    .nullable(),
});
export type GovernanceResponse = z.infer<typeof governanceResponseSchema>;
