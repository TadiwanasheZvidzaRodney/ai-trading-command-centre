'use client';
import useSWR from 'swr';
import { useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '../../lib/api';
import { age } from '../../lib/mt5';
type Audit = {
  checked: number;
  collections: {
    collection: string;
    documents: number;
    duplicateGroups: number;
    extraDocuments: number;
    index: 'verified' | 'missing' | 'unavailable';
  }[];
  deviceCount: number;
  journalSnapshots: number;
  duplicatePositionTickets: number;
  nonCanonicalDealIds: number;
};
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
  const [requestedOwner, setRequestedOwner] = useState<string | null>(null);
  const auditPath = '/api/v1/mt5/duplicate-audit';
  const audit = useSWR(
    requestedOwner === owner ? [auditPath, owner] : null,
    () => api.get<Audit>(auditPath),
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false },
  );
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
      <div className="desk-line">
        <h3>Database integrity</h3>
        <button
          className="btn"
          disabled={audit.isValidating}
          onClick={() => {
            if (requestedOwner === owner) void audit.mutate();
            else setRequestedOwner(owner);
          }}
        >
          {audit.isValidating ? 'Auditing…' : 'Run duplicate audit'}
        </button>
      </div>
      {audit.error ? (
        <p role="alert">Audit failed. Check database access and try again.</p>
      ) : audit.data ? (
        <>
          <span className="hint">
            Read-only · Checked {stamp(audit.data.checked)} · Your paired devices
          </span>
          {audit.data.collections.map((row) => (
            <div key={row.collection} className="review-row">
              <span>
                {row.collection.replace('mt5_', '').replaceAll('_', ' ')} · {row.documents} records
              </span>
              <strong>
                {row.duplicateGroups} duplicate groups · {row.extraDocuments} extra records · Index{' '}
                {row.index}
                {row.documents === 0 ? ' · No records to test' : ''}
              </strong>
            </div>
          ))}
          <div className="review-row">
            <span>Noncanonical deal IDs</span>
            <strong>{audit.data.nonCanonicalDealIds}</strong>
          </div>
          <div className="review-row">
            <span>Duplicate position tickets</span>
            <strong>
              {audit.data.duplicatePositionTickets} across {audit.data.journalSnapshots} journal
              snapshots
            </strong>
          </div>
        </>
      ) : (
        <p className="hint">
          Check persisted candles, revisions and demo deal tickets without changing records.
        </p>
      )}
    </section>
  );
}
