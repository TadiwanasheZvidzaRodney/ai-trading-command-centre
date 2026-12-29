'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { ShieldCheck, LockKeyhole, RefreshCw } from 'lucide-react';
import {
  executionControlSchema,
  shadowConfirmation,
  shadowApprovalHours,
  type ExecutionControl as Control,
} from '@atc/shared';
import { api, ApiError } from '../../lib/api';
import { connection, type Device } from '../../lib/mt5';
import styles from './execution.module.css';
import { ShadowRisk } from './ShadowRisk';
import { ProtectionEvidence } from './ProtectionEvidence';
import { Governance } from './Governance';
import { Qualification } from './Qualification';
import { GovernanceDiagnostics } from './GovernanceDiagnostics';

const gates = {
  'historical-evidence': 'Historical clock, tick, news and cost evidence',
  'sensitivity-review': 'Independent sensitivity and holdout review',
  'prospective-evaluation': 'Prospective 30-day evaluation',
  'broker-risk': 'Broker-aware risk and sizing',
  'protection-reconciliation': 'Protection and reconciliation drills',
  'live-shadow-verification': 'Live shadow verification',
} as const;
const approvalLabels = {
  none: 'Not approved',
  approved: 'Review approved',
  expired: 'Expired',
  revoked: 'Revoked',
  invalidated: 'Device binding changed',
  unavailable: 'Observer unavailable',
} as const;
function timestamp(utc: string) {
  return (
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Harare',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(utc)) + ' CAT'
  );
}

export function ExecutionPanel({
  data,
  unavailable,
  busy,
  confirmed,
  deviceFresh,
  onConfirm,
  onApprove,
  onRevoke,
  onRefresh,
  notice,
}: {
  data?: Control;
  unavailable: boolean;
  busy: boolean;
  confirmed: boolean;
  deviceFresh: boolean;
  onConfirm: (value: boolean) => void;
  onApprove: () => void;
  onRevoke: () => void;
  onRefresh: () => void;
  notice?: string;
}) {
  const d = unavailable ? undefined : data;
  const approvalLabel = !d
    ? 'Unknown'
    : d.approvalState === 'approved' && (!deviceFresh || !d.observerFresh)
      ? approvalLabels.unavailable
      : approvalLabels[d.approvalState];
  return (
    <div className={styles.panel}>
      <div className={styles.top}>
        <div>
          <div className={styles.kicker}>
            <ShieldCheck size={16} /> Demo shadow review
          </div>
          <h3>Execution control</h3>
        </div>
        <span className="badge warn">
          <LockKeyhole size={14} /> Execution disabled
        </span>
      </div>
      <div className={styles.metrics}>
        <div>
          <span>Strategy</span>
          <strong>ATC-001 / 1.0.0</strong>
        </div>
        <div>
          <span>Observer</span>
          <strong>{!d ? 'Unknown' : d.observerFresh && deviceFresh ? 'Fresh' : 'Not fresh'}</strong>
        </div>
        <div>
          <span>Local Executor</span>
          <strong>Unverified</strong>
        </div>
        <div>
          <span>Review approval</span>
          <strong>{approvalLabel}</strong>
        </div>
      </div>
      <p className={styles.note}>
        An approval records your intent to review a shadow session. It expires after{' '}
        {shadowApprovalHours} hours, does not activate MT5 and cannot authorize orders.
      </p>
      {unavailable ? (
        <div className={styles.row} role="alert">
          <p>Approval status unavailable. Changes are blocked.</p>
          <button className="btn" type="button" onClick={onRefresh}>
            Retry
          </button>
        </div>
      ) : !d ? (
        <p role="status">Checking review approval…</p>
      ) : (
        <>
          {d.lastDecision && (
            <p className={styles.note}>
              Last decision: {timestamp(d.lastDecision.atUtc)}.
              {d.lastDecision.expiresAtUtc && (
                <> Expires: {timestamp(d.lastDecision.expiresAtUtc)}.</>
              )}
            </p>
          )}
          {d.canApprove && (
            <div className={styles.confirm}>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy || !deviceFresh}
                  onChange={(e) => onConfirm(e.target.checked)}
                />
                <span>I approve shadow review only. No trading or remote activation.</span>
              </label>
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy || !deviceFresh || !confirmed}
                onClick={onApprove}
              >
                Approve review
              </button>
            </div>
          )}
          <div className={styles.row}>
            {d.lastDecision?.action === 'approve' && (
              <button className="btn btn-ghost" type="button" disabled={busy} onClick={onRevoke}>
                Revoke review approval
              </button>
            )}
            <button className="btn" type="button" disabled={busy} onClick={onRefresh}>
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
          {notice && <p role="status">{notice}</p>}
          <details>
            <summary>Approval history ({d.history.length})</summary>
            {d.history.length ? (
              <ul className={styles.history}>
                {[...d.history].reverse().map((event) => (
                  <li key={event.revision}>
                    <span>
                      {event.action === 'approve' ? 'Review approved' : 'Approval revoked'}
                    </span>
                    <time dateTime={event.atUtc}>{timestamp(event.atUtc)}</time>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.note}>No review decisions recorded.</p>
            )}
          </details>
        </>
      )}
      <div className={styles.gates}>
        <h4>Research and safety gates</h4>
        <ul>
          {Object.values(gates).map((gate) => (
            <li key={gate}>
              <span>{gate}</span>
              <span className="badge warn">Open</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
function DeviceExecution({
  device,
  owner,
  deviceFresh,
  cached,
}: {
  device: Device;
  owner: string;
  deviceFresh: boolean;
  cached: boolean;
}) {
  const path = '/api/v1/mt5/devices/' + encodeURIComponent(device.id) + '/execution-control';
  const { data, error, mutate, isValidating } = useSWR(
    [path, owner],
    async () => executionControlSchema.parse(await api.get<unknown>(path)),
    {
      refreshInterval: 10000,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      shouldRetryOnError: false,
    },
  );
  const [confirmationRevision, confirm] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const unavailable = cached || !!error;
  const busy = saving || isValidating;
  async function change(action: 'approve' | 'revoke') {
    if (
      !data ||
      unavailable ||
      busy ||
      (action === 'approve' &&
        (!deviceFresh || !data.canApprove || confirmationRevision !== data.revision))
    )
      return;
    setSaving(true);
    confirm(null);
    setNotice('');
    try {
      const next = executionControlSchema.parse(
        await api.post(
          path,
          action === 'approve'
            ? {
                action,
                revision: data.revision,
                confirmation: shadowConfirmation,
              }
            : { action, revision: data.revision },
        ),
      );
      await mutate(next, false);
      setNotice(
        action === 'approve'
          ? 'Review decision recorded. Execution remains disabled.'
          : 'Review approval revoked.',
      );
    } catch (e) {
      setNotice(
        e instanceof ApiError && e.status === 409
          ? 'Review state changed. Refresh before editing.'
          : 'Could not confirm the change. Refresh to verify its status.',
      );
      await mutate();
    } finally {
      setSaving(false);
    }
  }
  return (
    <ExecutionPanel
      data={data}
      unavailable={unavailable}
      busy={busy}
      deviceFresh={deviceFresh}
      confirmed={!!data && confirmationRevision === data.revision}
      onConfirm={(value) => confirm(value && data ? data.revision : null)}
      onApprove={() => void change('approve')}
      onRevoke={() => void change('revoke')}
      onRefresh={() => {
        confirm(null);
        void mutate();
      }}
      notice={notice}
    />
  );
}
export function ExecutionControl({
  devices,
  owner,
  elapsed,
  cached,
}: {
  devices: Device[];
  owner: string;
  elapsed: number;
  cached: boolean;
}) {
  const [selected, select] = useState<string | null>(null);
  const chosen =
    devices.find((d) => d.id === selected) ??
    devices.find((d) => connection(d, elapsed, cached).fresh) ??
    devices.find((d) => d.state !== 'revoked') ??
    devices[0];
  if (!chosen) return null;
  return (
    <section className={'card ' + styles.shell} aria-label="Execution control">
      {devices.length > 1 && (
        <label className={styles.selector}>
          Review terminal
          <select className="input" value={chosen.id} onChange={(e) => select(e.target.value)}>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} · {d.symbol}
                {d.state === 'revoked' ? ' (revoked)' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      <DeviceExecution
        key={chosen.id}
        device={chosen}
        owner={owner}
        deviceFresh={connection(chosen, elapsed, cached).fresh}
        cached={cached}
      />
      <Qualification key={chosen.id + ':qualification'} />
      <Governance
        key={chosen.id + ':governance'}
        deviceId={chosen.id}
        owner={owner}
        fresh={connection(chosen, elapsed, cached).fresh}
        cached={cached}
      />
      <GovernanceDiagnostics
        key={chosen.id + owner + 'diagnostics'}
        deviceId={chosen.id}
        owner={owner}
        cached={cached}
      />
      <ProtectionEvidence
        key={chosen.id + ':protection'}
        deviceId={chosen.id}
        owner={owner}
        fresh={connection(chosen, elapsed, cached).fresh}
      />
      <ShadowRisk
        key={chosen.id + ':risk'}
        deviceId={chosen.id}
        deviceFresh={connection(chosen, elapsed, cached).fresh}
        accountCurrency={chosen.broker?.accountCurrency}
      />
    </section>
  );
}
