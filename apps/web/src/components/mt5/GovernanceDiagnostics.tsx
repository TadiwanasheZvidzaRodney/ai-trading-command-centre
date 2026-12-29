'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { governanceDiagnosticsSchema, type GovernanceDiagnostics as Report } from '@atc/shared';
import { api } from '../../lib/api';
import styles from './execution.module.css';

export function compareGovernanceSamples(previous: Report, current: Report) {
  const a = previous.governance,
    b = current.governance;
  const comparable =
    a.record === 'observed' &&
    b.record === 'observed' &&
    a.revision !== null &&
    b.revision !== null &&
    a.observedAtUtc !== null &&
    b.observedAtUtc !== null &&
    Date.parse(previous.checkedAtUtc) < Date.parse(current.checkedAtUtc);
  return {
    revisionAdvanced: comparable ? b.revision! > a.revision! : null,
    observedSampleAdvanced: comparable
      ? Date.parse(b.observedAtUtc!) > Date.parse(a.observedAtUtc!)
      : null,
    existingLocksPreserved:
      comparable && a.locks.length ? a.locks.every((l) => b.locks.includes(l)) : null,
  };
}
const stamp = (s: string | null) =>
  s ? new Date(s).toLocaleString('en-GB', { timeZone: 'Africa/Harare' }) + ' CAT' : 'Unavailable';
export function GovernanceDiagnosticsView({ data }: { data: Report }) {
  const { observer: o, governance: g, notifications: n } = data;
  return (
    <>
      <div className={styles.metrics}>
        <div>
          <span>Observer / journal</span>
          <strong>{o.fresh && o.currentJournal ? 'Current' : 'Unavailable or stale'}</strong>
          <span>
            {o.heartbeatAgeMs === null
              ? 'Unknown age'
              : Math.round(o.heartbeatAgeMs / 1000) + 's heartbeat'}
          </span>
        </div>
        <div>
          <span>Persisted account record</span>
          <strong>{g.record}</strong>
          <span>
            Revision {g.revision ?? 'unavailable'} · index {g.accountUniqueIndex}
          </span>
        </div>
        <div>
          <span>Ledger count / duplicate positions</span>
          <strong>
            {o.ledgerComplete === null
              ? 'Unverified'
              : o.ledgerComplete
                ? 'Complete'
                : 'Incomplete'}
          </strong>
          <span>
            Deals: {o.ledgerDocuments ?? 'unknown'} · Duplicate tickets:{' '}
            {o.duplicatePositionTickets ?? 'unknown'}
          </span>
        </div>
        <div>
          <span>Governance push receipts</span>
          <strong>{n.status}</strong>
          <span>
            {n.acceptedReceipts} accepted / {n.matchingReceipts} matched
          </span>
        </div>
      </div>
      <div className={styles.gates}>
        <h4>Persisted evidence</h4>
        <ul>
          <li>
            <span>Last governance sample</span>
            <strong>{stamp(g.observedAtUtc)}</strong>
          </li>
          <li>
            <span>Daily observed baseline</span>
            <strong>{stamp(g.firstObservedUtc)}</strong>
          </li>
          <li>
            <span>Recorded locks</span>
            <strong>
              {g.locks.length
                ? g.locks.join(', ')
                : g.record === 'observed'
                  ? 'None observed'
                  : 'Unverified'}
            </strong>
          </li>
          <li>
            <span>Matching notices / expected</span>
            <strong>
              {n.matchingNotices} / {n.scopedExpected}
            </strong>
          </li>
          <li>
            <span>Registered push targets</span>
            <strong>{n.pushTargets}</strong>
          </li>
          <li>
            <span>Receipt retry limit</span>
            <strong>
              {n.attemptCapRespected === null
                ? 'Unexercised'
                : n.attemptCapRespected
                  ? 'Within cap'
                  : 'Mismatch'}
            </strong>
          </li>
        </ul>
      </div>
      <p className={styles.note}>
        Checked {stamp(data.checkedAtUtc)}. Provider acceptance is not handset receipt. No lock or
        notice is not a successful lock or delivery drill. Actual protection, daily P&amp;L and
        terminal enforcement remain unverified.
      </p>
    </>
  );
}
export function GovernanceDiagnostics({
  deviceId,
  owner,
  cached,
}: {
  deviceId: string;
  owner: string;
  cached: boolean;
}) {
  const [requested, setRequested] = useState(false);
  const [copied, setCopied] = useState(false);
  const [previous, setPrevious] = useState<Report>();
  const path = '/api/v1/mt5/devices/' + encodeURIComponent(deviceId) + '/governance-diagnostics';
  const audit = useSWR(
    !cached && requested ? [path, owner] : null,
    async () => governanceDiagnosticsSchema.parse(await api.get(path)),
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false },
  );
  const data = !cached && !audit.error && !audit.isValidating ? audit.data : undefined;
  return (
    <details className={styles.panel}>
      <summary>Read-only governance diagnostics</summary>
      <p className={styles.note}>
        Inspect persisted records without evaluating policy, changing locks or sending
        notifications.
      </p>
      <div className={styles.row}>
        <button
          className="btn"
          disabled={cached || audit.isValidating}
          onClick={() => {
            setCopied(false);
            if (requested) {
              if (data) setPrevious(data);
              void audit.mutate();
            } else setRequested(true);
          }}
        >
          {audit.isValidating ? 'Checking…' : requested ? 'Refresh audit' : 'Run audit'}
        </button>
        {data && (
          <button
            className="btn"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  JSON.stringify(
                    previous
                      ? {
                          previous,
                          current: data,
                          comparison: compareGovernanceSamples(previous, data),
                        }
                      : data,
                    null,
                    2,
                  ),
                );
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? 'Copied' : 'Copy redacted report'}
          </button>
        )}
      </div>
      {cached && <p role="status">Offline or cached device information; audit unavailable.</p>}
      {audit.error && (
        <p role="alert">Audit unavailable. Refresh and verify your connection and session.</p>
      )}
      {data && <GovernanceDiagnosticsView data={data} />}
      {data && previous && (
        <div className={styles.gates}>
          <h4>Compared with previous sample</h4>
          <p className={styles.note}>
            Same selected device; does not independently establish account continuity after
            re-pairing.
          </p>
          <ul>
            {Object.entries({
              'Revision advanced': compareGovernanceSamples(previous, data).revisionAdvanced,
              'Observed timestamp advanced': compareGovernanceSamples(previous, data)
                .observedSampleAdvanced,
              'Previously observed locks preserved': compareGovernanceSamples(previous, data)
                .existingLocksPreserved,
            }).map(([label, result]) => (
              <li key={label}>
                <span>{label}</span>
                <strong>{result === null ? 'Not exercised' : result ? 'Yes' : 'No'}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}
