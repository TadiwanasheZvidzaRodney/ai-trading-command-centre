import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PaperKillSwitchStatus, PaperMonitoringStatus } from './monitoring';

describe('paper monitoring status', () => {
  it('distinguishes configured scheduling from a verified evaluation', () => {
    const disabled = renderToStaticMarkup(createElement(PaperMonitoringStatus, { enabled: false }));
    expect(disabled).toContain('Scheduler disabled');
    expect(disabled).toContain('not evaluated automatically');

    const enabled = renderToStaticMarkup(createElement(PaperMonitoringStatus, { enabled: true }));
    expect(enabled).toContain('Scheduler configured');
    expect(enabled).toContain('does not confirm a recent evaluation');
    expect(enabled).toContain('API is stopped');
  });

  it('does not call an unavailable status disabled or enabled', () => {
    const unknown = renderToStaticMarkup(createElement(PaperMonitoringStatus, { enabled: undefined }));
    expect(unknown).toContain('Scheduler status unavailable');
    expect(unknown).not.toContain('Scheduler disabled');
  });

  it('does not report an unavailable kill switch as off', () => {
    const unknown = renderToStaticMarkup(createElement(PaperKillSwitchStatus, { enabled: undefined }));
    expect(unknown).toContain('Kill switch: unavailable');
    expect(renderToStaticMarkup(createElement(PaperKillSwitchStatus, { enabled: false }))).toContain('Kill switch: off');
    expect(renderToStaticMarkup(createElement(PaperKillSwitchStatus, { enabled: true }))).toContain('Kill switch: ON');
  });
});
