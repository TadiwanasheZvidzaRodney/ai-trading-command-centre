'use client';
import useSWR from 'swr';
import Link from 'next/link';
import { api, ApiError } from '../../lib/api';
import { age } from '../../lib/mt5';
type Check = {
  checked: number;
  enabled: boolean;
  calendar: string;
  push: number;
  rows: {
    id: string;
    name: string;
    state: string;
    age: number | null;
    quote: string;
    quoteAge: number | null;
    through?: number;
    scanner: string;
    closed: number | null;
    synced: string | null;
  }[];
};
const stamp = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Harare' }) + ' CAT';
export function SystemHealth({ owner }: { owner: string }) {
  const path = '/api/v1/mt5/health';
  const { data, error, mutate, isValidating } = useSWR([path, owner], () => api.get<Check>(path), {
    refreshInterval: 15000,
  });
  return (
    <section className="card desk-panel challenge" id="system-health">
      <div className="desk-line">
        <h2>System health</h2>
        <button className="btn" disabled={isValidating} onClick={() => void mutate()}>
          Refresh
        </button>
      </div>
      {error ? (
        <p role="alert">
          {error instanceof ApiError && error.status === 404
            ? 'MT5 Observer disabled or unavailable.'
            : 'Health check failed. Check API, database and session.'}
        </p>
      ) : !data ? (
        <p>Checking connections…</p>
      ) : (
        <>
          <div className="review-stats">
            {Object.entries({
              'API & database': 'Reachable',
              Calendar: data.calendar,
              'Background checks': data.enabled ? 'Enabled' : 'Disabled',
              'Push browsers': data.push,
              Execution: 'Disabled',
            }).map(([k, v]) => (
              <div key={k}>
                {k}
                <strong>{v}</strong>
              </div>
            ))}
          </div>
          <span className="hint">Checked {stamp(data.checked)} · Refreshes every 15 seconds</span>
          {!data.rows.length && (
            <Link className="btn" href="/mt5">
              Pair a demo terminal
            </Link>
          )}
          {data.rows.map((d) => (
            <div key={d.id}>
              <div className="desk-line">
                <strong>{d.name}</strong>
                <Link href="/mt5">
                  {d.state} · {age(d.age)}
                </Link>
              </div>
              {Object.entries({
                'Broker price': d.quote + ' · ' + age(d.quoteAge),
                'Last M5 close': d.through ? stamp((d.through + 300) * 1000) : 'No candles',
                'Setup scanner': d.scanner,
                'Trade reconciliation': d.synced
                  ? d.closed + ' complete · ' + stamp(Date.parse(d.synced))
                  : 'Awaiting consistent history',
              }).map(([k, v]) => (
                <div className="review-row" key={k}>
                  <span>{k}</span>
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
