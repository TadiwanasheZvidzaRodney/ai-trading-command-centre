import { z } from 'zod';
import { isoDateSchema } from './schemas';
import { nowIso } from './time';

/**
 * Shared HTTP contract for successful and failed API responses.
 *
 * Enveloped endpoints return `ApiSuccess<T>` or `ApiErrorBody`. Some older
 * endpoints (including health checks) still return bare payloads.
 */
export interface ApiSuccess<T> {
  status: 'ok';
  data: T;
  timestamp: string;
}

export function apiSuccess<T>(data: T, timestamp: string = nowIso()): ApiSuccess<T> {
  return { status: 'ok', data, timestamp };
}

export const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.string().min(1).max(120),
    message: z.string().min(1).max(2000),
    details: z.unknown().optional(),
    requestId: z.string().max(200).optional(),
  }),
});

export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;

export function apiSuccessSchema<T extends z.ZodTypeAny>(data: T) {
  return z.object({
    status: z.literal('ok'),
    data,
    timestamp: isoDateSchema,
  });
}
