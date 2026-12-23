'use client';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { CandleSeries, Mt5Frame } from '@atc/shared';
import type { TechnicalIndicators } from '@atc/technical-analysis';
import { api } from '../../lib/api';
import { useAuthStatus } from '../../lib/hooks';
import { devicesPath, connection, type Device } from '../../lib/mt5';
import { useDevices } from './useDevices';
import { SetupScanner } from './SetupScanner';
import { PriceChart } from '../PriceChart';
import { ChartWithIndicators } from '../ChartWithIndicators';
import { PatternsPanel } from '../PatternsPanel';
import { StructurePanel } from '../StructurePanel';
import styles from './connections.module.css';

import type { Pattern } from './annotations';
type Dataset = {
  setups?: Pattern[];
  datasetId: string;
  symbol: string;
  basis: 'bid' | 'last';
  digits: number;
  revision: number;
  series: CandleSeries;
  analysis: TechnicalIndicators | null;
};
export function ResearchSource({
  children,
  technical = false,
}: {
  children: ReactNode;
  technical?: boolean;
}) {
  const [target, setTarget] = useState('');
  const [broker, setBroker] = useState(false);
  useEffect(() => {
    const sync = () => {
      const [source, params] = window.location.hash.split('?');
      setBroker(source === '#mt5');
      setTarget(params ?? '');
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  return (
    <div className="page">
      <div className={styles.row}>
        <strong>Chart source</strong>
        <div className="segmented" role="group" aria-label="Chart source">
          {['Reference', 'MT5 demo'].map((label, i) => (
            <button
              type="button"
              key={label}
              aria-pressed={broker === Boolean(i)}
              className={'segmented-item' + (broker === Boolean(i) ? ' active' : '')}
              onClick={() => {
                setTarget('');
                setBroker(Boolean(i));
                window.history.replaceState(
                  window.history.state,
                  '',
                  window.location.pathname + window.location.search + (i ? '#mt5' : ''),
                );
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {broker ? (
        <Session key={target} target={new URLSearchParams(target)} technical={technical} />
      ) : (
        children
      )}
    </div>
  );
}
function Session({ target, technical }: { target: URLSearchParams; technical: boolean }) {
  const { data, error } = useAuthStatus();
  if (!data && !error) return <p role="status">Checking session…</p>;
  if (error || data?.mode !== 'session' || !data.authenticated || !data.user)
    return (
      <p>
        MT5 charts require a signed-in session. <Link href="/login">Sign in</Link>
      </p>
    );
  return (
    <Workspace target={target} key={data.user.id} owner={data.user.id} technical={technical} />
  );
}
export function Workspace({
  target,
  owner,
  technical,
}: {
  target?: URLSearchParams;
  owner: string;
  technical: boolean;
}) {
  const { devices, error, elapsed, refresh } = useDevices();
  const [selected, select] = useState(target?.get('device') ?? '');
  const [tf, setFrame] = useState<Mt5Frame>('M5');
  const [limit, setLimit] = useState(target?.has('setup') ? 500 : 200);
  const active = devices?.filter((d) => d.state !== 'revoked') ?? [];
  const device = active.find((d) => d.id === selected);
  const checkpoint = device?.history?.[tf];
  const available = device && connection(device, elapsed, !!error).state === 'connected';
  return (
    <section className={'card card-body ' + styles.stack}>
      <div className={styles.row}>
        <h2>MT5 · {technical ? 'Technical analysis' : 'Gold chart'}</h2>
        <Link href="/mt5" className="btn">
          Manage terminals
        </Link>
      </div>
      <div className={styles.row}>
        <label className="field" style={{ minWidth: 0, maxWidth: '100%' }}>
          Demo terminal
          <select className="select" value={selected} onChange={(e) => select(e.target.value)}>
            <option value="">Choose a terminal</option>
            {active.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} · {d.symbol} · …{d.id.slice(-6)}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ minWidth: 0, maxWidth: '100%' }}>
          Timeframe
          <select
            className="select"
            value={tf}
            onChange={(e) => setFrame(e.target.value as Mt5Frame)}
          >
            {['M1', 'M5', 'M15', 'H1'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="field" style={{ minWidth: 0, maxWidth: '100%' }}>
          Closed bars
          <select
            className="select"
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          >
            {[100, 200, 500].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      {error ? (
        <div role="alert">
          MT5 unavailable.{' '}
          {error === 'disabled' ? (
            'Observer ingestion is disabled.'
          ) : error === 'session' ? (
            'Sign in again.'
          ) : (
            <button className="btn" onClick={refresh}>
              Retry
            </button>
          )}
        </div>
      ) : !devices ? (
        <p role="status">Checking terminals…</p>
      ) : !device ? (
        <p>
          {selected
            ? 'Selected terminal unavailable.'
            : active.length
              ? 'Choose a terminal to inspect its broker candles.'
              : 'Pair a demo terminal to get started.'}
        </p>
      ) : !available ? (
        <p role="alert">MT5 unavailable · {connection(device, elapsed, false).status}</p>
      ) : !checkpoint ? (
        <p>No closed {tf} candles received. Check history sync on the Observer.</p>
      ) : (
        <>
          {technical && tf === 'M5' && <SetupScanner key={device.id} id={device.id} />}
          <WindowView
            key={JSON.stringify([
              'mt5',
              owner,
              device.id,
              device.symbol,
              tf,
              limit,
              checkpoint.revision,
            ])}
            initial={selected === target?.get('device') ? target.get('setup') : null}
            device={device}
            tf={tf}
            limit={limit}
            technical={technical}
          />
        </>
      )}
    </section>
  );
}
function WindowView({
  initial,
  device,
  tf,
  limit,
  technical,
}: {
  initial: string | null;
  device: Device;
  tf: Mt5Frame;
  limit: number;
  technical: boolean;
}) {
  const [data, setData] = useState<Dataset | null>(null);
  const [choice, choose] = useState(initial);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { id, symbol } = device;
  const revision = device.history?.[tf]?.revision;
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let disposed = false;
    api
      .get<Dataset>(
        devicesPath +
          '/' +
          encodeURIComponent(id) +
          '/research?timeframe=' +
          tf +
          '&limit=' +
          limit,
        controller.signal,
      )
      .then((result) => {
        if (disposed) return;
        if (
          result.symbol !== symbol ||
          result.series.timeframe !== ({ M1: '1m', M5: '5m', M15: '15m', H1: '1h' } as const)[tf] ||
          result.series.provider.id !== 'mt5' ||
          result.series.proxy ||
          result.revision !== revision
        )
          throw Error('Source mismatch');
        setData(result);
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      disposed = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [id, symbol, tf, limit, revision, retry]);
  if (failed)
    return (
      <div role="alert">
        MT5 candles unavailable.{' '}
        <button
          className="btn"
          onClick={() => {
            setFailed(false);
            setRetry(retry + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!data) return <p role="status">Loading closed candles…</p>;
  const { series, analysis, digits } = data;
  const patterns = data.setups ?? [];
  const setup = patterns.find((s) => s.id === choice);
  const props = {
    ...(setup ? { setup } : {}),
    series,
    pricePrecision: digits,
    tickSize: 10 ** -digits,
  };
  return (
    <>
      <div className={styles.row}>
        <h3>
          {symbol} · {tf} · {data.basis.toUpperCase()}
        </h3>
        <span className="badge">{series.candles.length} closed bars</span>
      </div>
      <p className="hint">
        Last open {series.to.slice(0, 16).replace('T', ' ')} UTC · Tick volume · Dataset{' '}
        {data.datasetId.slice(0, 12)}
      </p>
      {series.gaps.length > 0 && (
        <p role="alert">{series.gaps.length} unverified gaps. Missing bars are excluded.</p>
      )}
      {tf === 'M5' && (
        <div className="pattern-control">
          <label className="field">
            Cup &amp; handle · {patterns.length} found
            <select
              className="select"
              value={choice ?? ''}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Full chart</option>
              {choice && !setup && <option value={choice}>Setup outside current data</option>}
              {patterns.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.kind} · {new Date(s.time * 1000).toISOString().slice(5, 16).replace('T', ' ')}{' '}
                  UTC · {s.rim}
                </option>
              ))}
            </select>
          </label>
          {setup && (
            <span>
              Rim {setup.rim.toFixed(digits)} · Handle {setup.band} · {setup.context}. Pattern only.
              News checks are separate.
            </span>
          )}
          {choice && !setup && (
            <span role="status">This setup could not be reproduced in these bars.</span>
          )}
        </div>
      )}
      {technical && analysis ? (
        <>
          <ChartWithIndicators {...props} technical={analysis} />
          <details>
            <summary>Market structure</summary>
            <StructurePanel structure={analysis.structure} />
          </details>
          <details>
            <summary>Candlestick patterns ({analysis.patterns.length})</summary>
            <PatternsPanel patterns={analysis.patterns} />
          </details>
        </>
      ) : (
        <>
          {technical && <p>Indicators need at least 50 closed bars.</p>}
          <PriceChart {...props} />
        </>
      )}
    </>
  );
}
