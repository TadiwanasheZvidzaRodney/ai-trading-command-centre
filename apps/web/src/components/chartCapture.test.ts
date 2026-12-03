import { describe, expect, it, vi } from 'vitest';
import { captureChartLocally } from './chartCapture';

describe('local chart capture', () => {
  it('uses the chart library screenshot canvas without a network request', () => {
    const toDataURL = vi.fn(() => 'data:image/png;base64,fixture');
    const takeScreenshot = vi.fn(() => ({ toDataURL }));
    expect(captureChartLocally({ takeScreenshot })).toBe('data:image/png;base64,fixture');
    expect(takeScreenshot).toHaveBeenCalledOnce();
    expect(toDataURL).toHaveBeenCalledWith('image/png');
  });
});
