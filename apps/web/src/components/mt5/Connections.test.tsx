import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import { connection, spread, type Device } from '../../lib/mt5';
import { Connections, DeviceCard } from './Connections';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), devices: vi.fn() }));
vi.mock('../../lib/hooks', () => ({ useAuthStatus: mocks.auth }));
vi.mock('./useDevices', () => ({ useDevices: mocks.devices }));
const terminal: Device = {
  id: 'never-show-this-123456',
  name: 'Gold demo',
  symbol: 'XAUUSD.a',
  state: 'connected',
  ageMs: 0,
  quoteAgeMs: 500,
  quoteState: 'fresh',
  eaVersion: '0.2.0',
  receivedAtUtc: '2026-12-22T10:15:02.000Z',
  quote: {
    digits: 3,
    point: '0.001',
    spreadPoints: '24',
    tick: {
      bid: '3000.101',
      ask: '3000.125',
      brokerTimeRaw: '2026-12-22T12:15:01.500',
      utcOffsetMinutes: 120,
    },
  },
};
const render = (device = terminal, cached = false) =>
  renderToStaticMarkup(
    <DeviceCard device={device} elapsed={0} cached={cached} compact={false} onAction={() => {}} />,
  );
describe('MT5 device display', () => {
  it('ages the last quote separately from server receipts', () => {
    expect(connection(terminal, 14500, false).fresh).toBe(true);
    expect(connection(terminal, 14501, false)).toMatchObject({
      fresh: false,
      status: 'Connected',
      price: 'Stale quote',
    });
    expect(connection(terminal, 30000, false).status).toBe('Delayed');
    expect(connection(terminal, 60000, false).status).toBe('Offline');
  });
  it('does not promote a bad clock or disconnected broker to fresh', () => {
    expect(connection({ ...terminal, quoteAgeMs: -500 }, 1000, false).fresh).toBe(false);
    expect(connection({ ...terminal, quoteAgeMs: null }, 0, false).price).toBe('Time unverified');
    expect(connection({ ...terminal, state: 'disconnected' }, 0, false)).toMatchObject({
      status: 'Broker disconnected',
      fresh: false,
    });
  });
  it('preserves precision, with CAT and UTC and masked device id', () => {
    const html = render();
    for (const part of [
      '3000.101',
      '3000.125',
      '0.024',
      '12:15:02 CAT',
      '10:15:02.000Z',
      'XAUUSD.a',
      '123456',
    ])
      expect(html).toContain(part);
    expect(html).not.toContain('never-show-this');
    expect(spread({ ...terminal.quote!, digits: 2, spreadPoints: '135' })).toBe('1.35');
  });
  it('marks cached data and disables credential changes', () => {
    const html = render(terminal, true);
    expect(html).toContain('Last known quote');
    expect(html).not.toContain('Fresh quote');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });
  it('withholds readings and controls after revocation', () => {
    const html = render({ ...terminal, state: 'revoked', ageMs: null });
    expect(html).toContain('Revoked');
    expect(html).not.toContain('3000.101');
    expect(html).not.toContain('Rotate credential');
  });
  it('does not poll without an authenticated owner', () => {
    mocks.auth.mockReturnValue({ data: { mode: 'session', authenticated: false } });
    expect(renderToStaticMarkup(<Connections />)).toContain('/login');
    expect(mocks.devices).not.toHaveBeenCalled();
  });
  it('chooses a fresh terminal over a stale one for the overview', () => {
    mocks.auth.mockReturnValue({
      data: { mode: 'session', authenticated: true, user: { id: 'test' } },
    });
    mocks.devices.mockReturnValue({
      devices: [{ ...terminal, name: 'Old', quoteAgeMs: 50000 }, terminal],
      elapsed: 0,
    });
    const html = renderToStaticMarkup(<Connections compact />);
    expect(html).toContain('Gold demo');
    expect(html).not.toContain('Old');
    expect(html).toContain('href="/mt5"');
  });
});

it('shows broker fields only with reported metadata and blocks cached estimates', () => {
  expect(render()).toContain('Broker specs unavailable');
  const device: Device = {
    ...terminal,
    broker: {
      accountCurrency: 'EUR',
      profitCurrency: 'USD',
      baseCurrency: 'XAU',
      marginCurrency: 'USD',
      volumeMin: '0.01',
      volumeMax: '50',
      volumeStep: '0.01',
      tickSize: '0.001',
      tickValueLoss: '0.09',
      tickValueProfit: '0.08',
      contractSize: '100',
      stopsLevel: 25,
      freezeLevel: 10,
    },
  };
  const html = render(device);
  expect(html).toContain('EUR / USD / USD');
  expect(html).toContain('25 / 10 pts');
  expect(html).toContain('Demo equity (EUR)');
  expect(render(device, true)).toContain('Waiting for a fresh');
});
