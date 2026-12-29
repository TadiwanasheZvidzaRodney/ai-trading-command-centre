import { z } from 'zod';

// A report is evidence of what the Observer reported, never of an executed shadow plan.
export const protectionEvidenceSchema = z.strictObject({
  schema: z.literal('ATC-PROTECTION/1'),
  executionAllowed: z.literal(false),
  brokerProtectionVerified: z.literal(false),
  pendingOrdersVerified: z.literal(false),
  shadowReconciled: z.literal(false),
  checkedAtUtc: z.iso.datetime(),
  evidence: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('unavailable'),
      reason: z.enum(['observer-unavailable', 'journal-unavailable', 'invalid-snapshot']),
    }),
    z.strictObject({
      kind: z.literal('reported'),
      observedAtUtc: z.iso.datetime(),
      positionCount: z.int().min(0).max(64),
      reservedMargin: z.boolean(),
    }),
  ]),
});
export type ProtectionEvidence = z.infer<typeof protectionEvidenceSchema>;
