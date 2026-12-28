'use client';
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Plus, Radio, RefreshCw, MonitorSmartphone } from 'lucide-react';
import { useAuthStatus } from '../../lib/hooks';
import { connection, spread, type Device } from '../../lib/mt5';
import { BrokerRisk } from './BrokerRisk';
import { ExecutionControl } from './ExecutionControl';
import { DeviceDialog, type Action } from './DeviceDialog';
import { useDevices } from './useDevices';
import styles from './connections.module.css';

function receiptTime(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return (
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Harare',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(value)) + ' CAT'
  );
}

export function DeviceCard({
  device: d,
  elapsed,
  cached,
  compact,
  onAction,
}: {
  device: Device;
  elapsed: number;
  cached: boolean;
  compact: boolean;
  onAction: (a: Action) => void;
}) {
  const view = connection(d, elapsed, cached);
  const q = d.quote;
  return (
    <article className={'card ' + styles.device}>
      <div className={styles.row}>
        <div>
          <div className={styles.kicker}>
            <Radio size={14} /> MT5 · DEMO · {d.symbol}
          </div>
          <h3>{d.name}</h3>
        </div>
        <div className={styles.flags}>
          <span className={'badge ' + (view.fresh ? 'ok' : 'warn')}>{view.status}</span>
          {d.state !== 'revoked' && (
            <span className={view.fresh ? 'positive' : 'muted'}>{view.price}</span>
          )}
        </div>
      </div>
      {d.state !== 'revoked' && (
        <>
          <dl className={styles.prices} data-fresh={view.fresh}>
            <div>
              <dt>Bid</dt>
              <dd>{q?.tick.bid ?? '—'}</dd>
            </div>
            <div>
              <dt>Ask</dt>
              <dd>{q?.tick.ask ?? '—'}</dd>
            </div>
            <div>
              <dt>Spread</dt>
              <dd>
                {q ? spread(q) : '—'} {q && <small>{q.spreadPoints} pts</small>}
              </dd>
            </div>
          </dl>
          <div className={styles.row}>
            <span>
              Quote age <b>{view.tick}</b>
            </span>
            <span>
              Receipt age <b>{view.receipt}</b>
            </span>
            {compact && (
              <Link className="btn" href="/mt5">
                Connections <ArrowUpRight size={15} />
              </Link>
            )}
          </div>
        </>
      )}
      {!compact && (
        <div className={styles.details}>
          {d.state !== 'revoked' && (
            <details>
              <summary>Closed candle history</summary>
              <p>Last saved candle open · UTC</p>
              {(['M1', 'M5', 'M15', 'H1'] as const).map((tf) => {
                const checkpoint = d.history?.[tf];
                return (
                  <div key={tf} className={styles.row}>
                    <b>{tf}</b>
                    <span>
                      {checkpoint && Number.isFinite(checkpoint.through)
                        ? new Date(checkpoint.through * 1000)
                            .toISOString()
                            .slice(0, 16)
                            .replace('T', ' ') +
                          ' · ' +
                          checkpoint.basis
                        : 'No history'}
                    </span>
                  </div>
                );
              })}
            </details>
          )}
          {d.state !== 'revoked' && (
            <BrokerRisk key={d.broker?.accountCurrency} device={d} fresh={view.fresh} />
          )}
          <details>
            <summary>Device details and access</summary>
            <div className={styles.row}>
              <span>XAU/USD · …{d.id.slice(-6)}</span>
              <span>Observer {d.eaVersion ?? '—'}</span>
            </div>
            <div className={styles.row}>
              <span>Last receipt</span>
              <time dateTime={d.receivedAtUtc ?? undefined}>{receiptTime(d.receivedAtUtc)}</time>
            </div>
            {d.receivedAtUtc && (
              <div className={styles.row}>
                <span>UTC</span>
                <span>{d.receivedAtUtc}</span>
              </div>
            )}
            {d.state !== 'revoked' && (
              <div className={styles.actions}>
                <button
                  className="btn"
                  disabled={cached}
                  onClick={() => onAction({ kind: 'rotate', device: d })}
                >
                  Rotate credential
                </button>
                <button
                  className="btn btn-ghost negative"
                  disabled={cached}
                  onClick={() => onAction({ kind: 'revoke', device: d })}
                >
                  Revoke
                </button>
              </div>
            )}
          </details>
        </div>
      )}
    </article>
  );
}

function Workspace({ compact, owner }: { compact: boolean; owner: string }) {
  const { devices, error, elapsed, refresh } = useDevices();
  const [action, setAction] = useState<Action | null>(null);
  const close = useCallback(() => setAction(null), []);
  if (error === 'session')
    return (
      <Link className="btn" href="/login">
        Sign in to reconnect to MT5
      </Link>
    );
  if (error === 'disabled')
    return compact ? null : (
      <p className="card card-body">MT5 connections are disabled on this server.</p>
    );
  const active = devices?.filter((d) => d.state !== 'revoked') ?? [];
  const primary = active.find((d) => connection(d, elapsed, false).fresh) ?? active[0];
  const shown = compact ? (primary ? [primary] : []) : (devices ?? []);
  if (compact && !primary && !error)
    return (
      <Link href="/mt5" className="btn">
        <Radio size={16} />
        MT5 connections <ArrowUpRight size={16} />
      </Link>
    );
  return (
    <section className={styles.stack} aria-label="MT5 connections">
      {!compact && (
        <div className={styles.row}>
          <div>
            <h2 className="page-title">Demo terminals</h2>
            <p className="page-subtitle">Read-only · XAU/USD</p>
          </div>
          <div className={styles.actions}>
            <button className="btn" aria-label="Refresh devices" onClick={refresh}>
              <RefreshCw size={16} />
            </button>
            <button
              className="btn btn-primary"
              disabled={!devices || !!error}
              onClick={() => setAction({ kind: 'pair' })}
            >
              <Plus size={16} />
              Pair device
            </button>
          </div>
        </div>
      )}
      {error && (
        <div role="alert" className={'card card-body ' + styles.row}>
          <span>
            MT5 API unavailable.{' '}
            {shown.length ? 'Showing cached values.' : 'Connection status unknown.'}
          </span>
          <button className="btn" onClick={refresh}>
            Retry
          </button>
        </div>
      )}
      {!devices && !error && <p role="status">Checking devices…</p>}
      {devices?.length === 0 && !error && (
        <div className={'card ' + styles.empty}>
          <MonitorSmartphone size={34} />
          <h3>Connect your first demo terminal</h3>
          <p>
            Pair the Observer to see broker prices, spread and quote age here. No trading password
            is required.
          </p>
        </div>
      )}
      <div className={compact ? styles.stack : styles.grid}>
        {shown.map((d) => (
          <DeviceCard
            key={d.id}
            device={d}
            elapsed={elapsed}
            cached={!!error}
            compact={compact}
            onAction={setAction}
          />
        ))}
      </div>
      {!compact && devices && devices.length > 0 && (
        <ExecutionControl devices={devices} owner={owner} elapsed={elapsed} cached={!!error} />
      )}
      {!compact && (
        <details className="card card-body">
          <summary>How to connect MT5</summary>
          <ol>
            <li>
              Attach ATC Observer to your demo gold chart with the matching login, server and
              symbol.
            </li>
            <li>
              Pair the device here. Save your API origin and credential in the terminal-local
              configuration file.
            </li>
            <li>
              Allow the HTTPS origin in MT5 and enable uploads. Check the broker UTC offset if the
              quote time is unverified.
            </li>
          </ol>
        </details>
      )}
      {action && <DeviceDialog action={action} close={close} refresh={refresh} />}
    </section>
  );
}

export function Connections({ compact = false }: { compact?: boolean }) {
  const { data, error } = useAuthStatus();
  if (!data)
    return compact ? null : (
      <p role="status">{error ? 'Session service unavailable.' : 'Checking session…'}</p>
    );
  if (data.mode !== 'session')
    return compact ? null : <p>MT5 connections require session authentication.</p>;
  if (!data.authenticated || !data.user)
    return compact ? null : (
      <Link href="/login" className="btn">
        Sign in to manage MT5
      </Link>
    );
  return <Workspace key={data.user.id} compact={compact} owner={data.user.id} />;
}
