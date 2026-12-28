import { z } from 'zod';

// No schema here can describe an order, broker authorization, or remote activation.
export const shadowStrategy = 'ATC-001/1.0.0' as const;
export const shadowConfirmation = 'SHADOW REVIEW ONLY' as const;
export const shadowApprovalHours = 24;
export const shadowApprovalChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('approve'),
    revision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    confirmation: z.literal(shadowConfirmation),
  }),
  z.strictObject({
    action: z.literal('revoke'),
    revision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
  }),
]);
const timestamp = z.iso.datetime();
const decision = z.strictObject({
  revision: z.number().int().positive(),
  action: z.enum(['approve', 'revoke']),
  atUtc: timestamp,
  expiresAtUtc: timestamp.nullable(),
});
export const shadowGateIds = [
  'historical-evidence',
  'sensitivity-review',
  'prospective-evaluation',
  'broker-risk',
  'protection-reconciliation',
  'live-shadow-verification',
] as const;
export const executionControlSchema = z.strictObject({
  mode: z.literal('shadow-review'),
  strategy: z.literal(shadowStrategy),
  executionAllowed: z.literal(false),
  remoteActivation: z.literal(false),
  researchQualified: z.literal(false),
  localExecutorVerified: z.literal(false),
  observerFresh: z.boolean(),
  canApprove: z.boolean(),
  approvalState: z.enum(['none', 'approved', 'expired', 'revoked', 'invalidated', 'unavailable']),
  revision: z.number().int().nonnegative(),
  checkedAtUtc: timestamp,
  lastDecision: decision.nullable(),
  history: z.array(decision).max(20),
  openGates: z.tuple([
    z.literal('historical-evidence'),
    z.literal('sensitivity-review'),
    z.literal('prospective-evaluation'),
    z.literal('broker-risk'),
    z.literal('protection-reconciliation'),
    z.literal('live-shadow-verification'),
  ]),
});
export type ExecutionControl = z.infer<typeof executionControlSchema>;
export type ShadowApprovalChange = z.infer<typeof shadowApprovalChange>;
