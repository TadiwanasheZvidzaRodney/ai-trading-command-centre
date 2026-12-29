'use client';

import useSWR from 'swr';
import { governancePolicy, governanceResponseSchema, type GovernanceResponse } from '@atc/shared';
import { api } from '../../lib/api';
import styles from './execution.module.css';

const labels: Record<
  GovernanceResponse['blocks'][number] | GovernanceResponse['locks'][number],
  string
> = {
  'daily-observed-loss': 'Observed daily equity loss limit',
  'observed-drawdown': 'Observed drawdown limit',
  'loss-streak': 'Consecutive loss limit',
  'equity-depleted': 'Nonpositive equity',
  'observer-unavailable': 'Observer stale or unavailable',
  'journal-unavailable': 'Current account journal unavailable',
  'account-invalid': 'Account evidence invalid',
  'ledger-unavailable': 'Closed-trade ledger incomplete',
  'outside-session': 'Outside research sessions',
  'calendar-unavailable': 'Economic calendar unverified',
  'usd-news': 'High-impact USD news blackout',
  'exposure-present': 'Existing positions or reserved margin',
  cooldown: 'Loss cooldown active',
  'storage-unavailable': 'Safety storage unavailable',
  'snapshot-conflict': 'Snapshot changed; retry evaluation',
  'pending-orders-unverified': 'Pending orders unverified',
};
export function GovernanceView({
  data,
  fresh = true,
}: {
  data?: GovernanceResponse;
  fresh?: boolean;
}) {
  const e = fresh ? data?.evidence : null;
  return (
    <details className={styles.panel}>
      <summary>
        Shadow governance {data?.locks.length ? '· Locked' : '· Execution disabled'}
      </summary>
      {!fresh && <p className={styles.note}>Observer not current. Account metrics hidden.</p>}
      <div className={styles.metrics}>
        <div>
          <span>Observed daily equity decline / {governancePolicy.dailyObservedLossPct}% cap</span>
          <strong>{e?.dailyObservedLossPct ? e.dailyObservedLossPct + '%' : 'Unavailable'}</strong>
        </div>
        <div>
          <span>Observed peak drawdown / {governancePolicy.observedDrawdownPct}% cap</span>
          <strong>{e?.observedDrawdownPct ? e.observedDrawdownPct + '%' : 'Unavailable'}</strong>
        </div>
        <div>
          <span>Consecutive closed losses / {governancePolicy.maxConsecutiveLosses}</span>
          <strong>{e?.consecutiveLosses ?? 'Unavailable'}</strong>
        </div>
        <div>
          <span>Account-wide positions</span>
          <strong>{e?.positionCount ?? 'Unavailable'}</strong>
        </div>
      </div>
      {data ? (
        <div className={styles.gates}>
          <h4>Persistent locks and current blocks</h4>
          <ul>
            {data.locks.map((r) => (
              <li key={r}>
                <span>{labels[r]}</span>
                <span className="badge warn">Locked</span>
              </li>
            ))}
            {data.blocks.map((r) => (
              <li key={r}>
                <span>{labels[r]}</span>
                <span className="badge warn">Blocked</span>
              </li>
            ))}
          </ul>
          {e && (
            <p className={styles.note}>
              Account snapshot: <time dateTime={e.observedAtUtc}>{e.observedAtUtc}</time>. Daily
              baseline observed at {e.firstObservedUtc}.
            </p>
          )}
          {data.blocks.includes('cooldown') && e?.cooldownUntilUtc && (
            <p className={styles.note}>Cooldown until {e.cooldownUntilUtc}.</p>
          )}
        </div>
      ) : (
        <p role="status">Governance evaluation unavailable. Execution remains disabled.</p>
      )}
      <p className={styles.note}>
        Provisional research limits. Equity samples may miss intraday movements and include cash
        flows. Daily P&L and local enforcement of server limits are unverified. Sessions: weekdays
        08:00–11:00 London or New York local time.
      </p>
    </details>
  );
}
export function Governance({
  deviceId,
  owner,
  fresh,
  cached,
}: {
  deviceId: string;
  owner: string;
  fresh: boolean;
  cached: boolean;
}) {
  const path = '/api/v1/mt5/devices/' + encodeURIComponent(deviceId) + '/governance';
  const { data, error, isValidating } = useSWR(
    cached ? null : [path, owner],
    async () => governanceResponseSchema.parse(await api.post(path, {})),
    {
      refreshInterval: 30000,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      shouldRetryOnError: false,
    },
  );
  return <GovernanceView data={cached || error || isValidating ? undefined : data} fresh={fresh} />;
}
