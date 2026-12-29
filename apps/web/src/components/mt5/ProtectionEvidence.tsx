'use client';

import useSWR from 'swr';
import { protectionEvidenceSchema, type ProtectionEvidence as Evidence } from '@atc/shared';
import { api } from '../../lib/api';
import styles from './execution.module.css';

export function ProtectionView({ data, fresh }: { data?: Evidence; fresh: boolean }) {
  const e = fresh && data?.evidence.kind === 'reported' ? data.evidence : undefined;
  return (
    <details className={styles.panel}>
      <summary>Protection and reconciliation</summary>
      <div className={styles.metrics}>
        <div>
          <span>Reported positions</span>
          <strong>{e?.positionCount ?? 'Unavailable'}</strong>
        </div>
        <div>
          <span>Reserved margin</span>
          <strong>{e ? (e.reservedMargin ? 'Reported' : 'None reported') : 'Unavailable'}</strong>
        </div>
        <div>
          <span>Broker protection</span>
          <strong>Unverified</strong>
        </div>
        <div>
          <span>Shadow reconciliation</span>
          <strong>Unverified</strong>
        </div>
      </div>
      {e && (
        <p className={styles.note}>
          Observer snapshot: <time dateTime={e.observedAtUtc}>{e.observedAtUtc}</time>
        </p>
      )}
      <p className={styles.note}>
        Position counts do not prove that pending orders are absent or that stop-loss and
        take-profit are installed. Synthetic drills do not reconcile broker positions. Execution
        stays disabled.
      </p>
    </details>
  );
}
export function ProtectionEvidence({
  deviceId,
  owner,
  fresh,
}: {
  deviceId: string;
  owner: string;
  fresh: boolean;
}) {
  const path = '/api/v1/mt5/devices/' + encodeURIComponent(deviceId) + '/protection';
  const { data, error, isValidating } = useSWR(
    fresh ? [path, owner] : null,
    async () => protectionEvidenceSchema.parse(await api.get<unknown>(path)),
    {
      refreshInterval: 10000,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      shouldRetryOnError: false,
    },
  );
  return <ProtectionView data={error || isValidating ? undefined : data} fresh={fresh} />;
}
