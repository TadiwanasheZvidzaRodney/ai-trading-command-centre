import type { Mt5Observation, Mt5Frame, HistoryProgress } from '@atc/shared';

export const devicesPath = '/api/v1/mt5/devices';
export const signedOut = 'atc:session-ended';
export type Device = {
  history?: Partial<Record<Mt5Frame, HistoryProgress>>;
  broker?: Mt5Observation['broker'] | null;
  id: string;
  name: string;
  symbol: string;
  state: 'awaiting' | 'connected' | 'disconnected' | 'revoked' | 'delayed' | 'offline';
  ageMs: number | null;
  quoteAgeMs: number | null;
  quoteState: 'unverified' | 'stale' | 'fresh' | 'absent';
  receivedAtUtc: string | null;
  eaVersion: string | null;
  quote: {
    tick: NonNullable<Mt5Observation['tick']>;
    spreadPoints: string;
    digits: number;
    point: string;
  } | null;
};

export function age(ms: number | null) {
  if (ms === null || ms < 0) return '—';
  if (ms < 1000) return '<1s';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + 's';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
  return Math.floor(seconds / 3600) + 'h ' + (Math.floor(seconds / 60) % 60) + 'm';
}

export function connection(d: Device, elapsed: number, cached: boolean) {
  const receipt = d.ageMs === null ? null : d.ageMs + elapsed;
  const tick = d.quoteAgeMs === null || d.quoteAgeMs < 0 ? null : d.quoteAgeMs + elapsed;
  const state = cached
    ? 'cached'
    : receipt !== null && receipt >= 60000
      ? 'offline'
      : receipt !== null && receipt >= 30000
        ? 'delayed'
        : d.state;
  const fresh =
    state === 'connected' &&
    d.quoteState === 'fresh' &&
    tick !== null &&
    tick <= 15000 &&
    !!d.quote;
  const status = {
    cached: 'Cached',
    connected: 'Connected',
    awaiting: 'Awaiting first connection',
    revoked: 'Revoked',
    disconnected: 'Broker disconnected',
    offline: 'Offline',
    delayed: 'Delayed',
  }[state];
  const price = !d.quote
    ? 'No quote'
    : cached
      ? 'Last known quote'
      : tick === null || d.quoteState === 'unverified'
        ? 'Time unverified'
        : fresh
          ? 'Fresh quote'
          : 'Stale quote';
  return { state, status, price, fresh, receipt: age(receipt), tick: age(tick) };
}

// Use exact point units rather than subtracting floating-point prices.
export function spread(q: NonNullable<Device['quote']>) {
  const digits = q.digits;
  const raw = q.spreadPoints.padStart(digits + 1, '0');
  return digits ? raw.slice(0, -digits) + '.' + raw.slice(-digits) : raw;
}
