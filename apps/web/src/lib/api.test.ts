import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';

afterEach(() => vi.unstubAllGlobals());

describe('API client response contract', () => {
  it('unwraps a success envelope exactly once', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          status: 'ok',
          data: { data: 'domain value' },
          timestamp: '2026-11-20T12:00:00.000Z',
        }),
      ),
    );
    expect(await api.get('/test')).toEqual({ data: 'domain value' });
  });

  it('does not unwrap a bare payload merely because it contains data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: ['value'] })));
    expect(await api.get('/test')).toEqual({ data: ['value'] });
  });

  it('retains structured server error codes and details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json(
          {
            error: {
              code: 'QUOTE_UNAVAILABLE',
              message: 'No quote',
              details: { instrument: 'EUR/USD' },
            },
          },
          { status: 503 },
        ),
      ),
    );
    await expect(api.get('/test')).rejects.toMatchObject({
      name: 'ApiError',
      status: 503,
      code: 'QUOTE_UNAVAILABLE',
      details: { instrument: 'EUR/USD' },
    });
  });

  it('retains compatibility with bare health responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ status: 'ok', providers: [] })),
    );
    expect(await api.get('/health/providers')).toEqual({ status: 'ok', providers: [] });
  });

  it('uses a fallback message for unstructured failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 500 })));
    await expect(api.get('/test')).rejects.toBeInstanceOf(ApiError);
  });
});
