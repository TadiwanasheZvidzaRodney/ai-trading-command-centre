import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiErrorBodySchema, apiSuccess, apiSuccessSchema } from './api';

describe('shared API envelopes', () => {
  it('wraps a typed payload with a timestamp', () => {
    const timestamp = '2026-11-20T12:00:00.000Z';
    const body = apiSuccess({ count: 1 }, timestamp);
    expect(apiSuccessSchema(z.object({ count: z.number() })).parse(body)).toEqual({
      status: 'ok',
      data: { count: 1 },
      timestamp,
    });
  });

  it('rejects an invalid payload or timestamp', () => {
    const schema = apiSuccessSchema(z.object({ count: z.number() }));
    expect(schema.safeParse(apiSuccess({ count: 'invalid' })).success).toBe(false);
    expect(schema.safeParse(apiSuccess({ count: 1 }, 'invalid')).success).toBe(false);
  });

  it('preserves structured error details', () => {
    const body = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid instrument',
        details: [{ path: 'instrument' }],
        requestId: 'request-1',
      },
    };
    expect(apiErrorBodySchema.parse(body)).toEqual(body);
  });
});
