import { beforeEach, describe, expect, it, vi } from 'vitest';
import useSWR from 'swr';
import { useCandles, useTechnical, useTechnicalPatterns, useTechnicalStructure } from './hooks';

vi.mock('swr', () => ({ default: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

describe('technical hooks', () => {
  it('retains already-unwrapped indicators', () => {
    const data = { indicators: { rsi_14: [58] }, patterns: [] };
    vi.mocked(useSWR).mockReturnValue({ data, isLoading: false } as ReturnType<typeof useSWR>);
    expect(useTechnical('EUR/USD', '1h', 80).data).toBe(data);
    expect(useSWR).toHaveBeenCalledWith(
      '/api/v1/technical/EUR/USD/1h?lookback=80',
      expect.any(Function),
      expect.any(Object),
    );
  });

  it('retains already-unwrapped structure', () => {
    const data = { trend: { direction: 'up', strength: 72 } };
    vi.mocked(useSWR).mockReturnValue({ data } as ReturnType<typeof useSWR>);
    expect(useTechnicalStructure('EUR/USD', '4h', 80).data).toEqual({ structure: data });
  });

  it('retains already-unwrapped patterns', () => {
    const data = { patterns: [{ pattern: 'doji', index: 12, confidence: 30 }] };
    vi.mocked(useSWR).mockReturnValue({ data } as ReturnType<typeof useSWR>);
    expect(useTechnicalPatterns('EUR/USD', '4h', 80).data).toBe(data);
  });

  it('returns null while loading and disables fetching without an instrument', () => {
    vi.mocked(useSWR).mockReturnValue({ data: undefined, isLoading: false } as ReturnType<
      typeof useSWR
    >);
    expect(useTechnical(null, '1h').data).toBeNull();
    expect(useTechnicalStructure(null, '1h').data).toBeNull();
    expect(useTechnicalPatterns(null, '1h').data).toBeNull();
    expect(useSWR).toHaveBeenCalledWith(null, expect.any(Function), expect.any(Object));
  });

  it('uses the chosen lookback for candles too', () => {
    vi.mocked(useSWR).mockReturnValue({ data: undefined } as ReturnType<typeof useSWR>);
    useCandles('EUR/USD', '1h', 80);
    expect(useSWR).toHaveBeenCalledWith(
      '/api/v1/market/candles/EUR/USD?timeframe=1h&limit=80',
      expect.any(Function),
      expect.any(Object),
    );
  });
});
