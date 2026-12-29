import { z } from 'zod';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.int().min(0);
const time = z.iso.datetime();
const screening = z.enum(['not-qualified', 'candidate-for-review']);
export const qualificationBundleSchema = z
  .strictObject({
    schema: z.literal('ATC-QUALIFICATION/1'),
    collectedAtUtc: time,
    origin: z.literal('local-unattested'),
    readiness: z.literal('not-qualified'),
    executionAllowed: z.literal(false),
    historical: z.strictObject({
      archiveHash: sha,
      benchmarkHash: sha,
      sourceHashesMatched: z.literal(true),
      chunks: z.int().min(1).max(36),
      declaredDays: z.int().min(1).max(180),
      observedSpanDays: z.number().min(0).max(180),
      ticks: count,
      mode: z.enum(['exploratory', 'strict']),
      evidenceIndependent: z.literal(false),
      screening: z.strictObject({ breakout: screening, retest: screening, breakout20: screening }),
    }),
    forward: z.strictObject({
      registrationDigest: sha,
      registeredAtUtc: time,
      startUtc: time,
      endUtc: time,
      state: z.enum(['pending', 'evaluation-required']),
      independentlyTimestamped: z.literal(false),
    }),
    broker: z
      .strictObject({
        hash: sha,
        checkedAtUtc: time,
        positions: count,
        pendingOrders: count,
        reservedMargin: z.boolean(),
        profitAvailable: z.boolean(),
        profitMatches: z.boolean(),
        marginAvailable: z.boolean(),
        marginWithinFree: z.boolean(),
        syntheticDrills: z.int().min(0).max(18),
        costsVerified: z.literal(false),
      })
      .nullable(),
    shadow: z
      .strictObject({
        files: z.int().positive(),
        scans: count,
        candidates: count,
        gaps: count,
        halts: count,
        authenticated: z.literal(false),
      })
      .nullable(),
  })
  .superRefine((r, ctx) => {
    const f = r.forward;
    const registered = Date.parse(f.registeredAtUtc),
      start = Date.parse(f.startUtc),
      end = Date.parse(f.endUtc),
      collected = Date.parse(r.collectedAtUtc);
    if (!(
      registered < start &&
      end - start === 30 * 86400000 &&
      registered <= collected &&
      (f.state === 'pending' ? collected < end : collected >= end)
    ))
      ctx.addIssue({
        code: 'custom',
        path: ['forward'],
        message: 'Invalid frozen forward interval',
      });
    if (
      r.broker &&
      (Date.parse(r.broker.checkedAtUtc) > collected ||
        (r.broker.profitMatches && !r.broker.profitAvailable) ||
        (r.broker.marginWithinFree && !r.broker.marginAvailable) ||
        ((r.broker.positions || r.broker.pendingOrders || r.broker.reservedMargin) &&
          (r.broker.profitAvailable || r.broker.marginAvailable)))
    )
      ctx.addIssue({ code: 'custom', path: ['broker'], message: 'Inconsistent broker reference' });
  });
export type QualificationBundle = z.infer<typeof qualificationBundleSchema>;
