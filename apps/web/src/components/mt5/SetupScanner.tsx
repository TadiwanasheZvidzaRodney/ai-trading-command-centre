'use client';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { devicesPath } from '../../lib/mt5';
import styles from './connections.module.css';

type EventRow = {
  time: number;
  kind: string;
  context: string;
  rim: number;
  reason: string;
  band?: string;
  result?: string;
  r?: number | null;
};
type Summary = {
  kind: string;
  count: number;
  occurrences: number;
  perSession: number;
  expectancy: number | null;
  stress: number | null;
  drawdown: number;
  longest: number;
};
type Report = {
  version: string;
  fingerprint: string;
  observed: number;
  holdout: number;
  start: number;
  latest: number;
  cost: number | null;
  blocked: string | null;
  metrics: Summary[];
  setups: EventRow[];
  audit: EventRow[];
  sessions: number;
};
const stamp = (t: number) =>
  new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const number = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : n.toFixed(2);
const name = (s: string) =>
  s === 'breakout20' ? '20-bar breakout' : s === 'retest' ? 'Retest' : 'Cup breakout';

function Events({ rows }: { rows: EventRow[] }) {
  return (
    <div className="table-wrap" style={{ maxHeight: 320 }}>
      <table>
        <thead>
          <tr>
            {['Closed at', 'Setup', 'Context', 'Rim', 'Handle', 'Outcome', 'Net R'].map((x) => (
              <th key={x}>{x}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s, i) => (
            <tr key={i}>
              <td style={{ whiteSpace: 'nowrap' }}>{stamp(s.time)}</td>
              <td>{name(s.kind)}</td>
              <td>{s.context}</td>
              <td>{s.rim}</td>
              <td>{s.band ?? '—'}</td>
              <td>{s.result === 'pending' && s.r === null ? 'Pending' : (s.result ?? s.reason)}</td>
              <td>{number(s.r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Evaluation({ report: r }: { report: Report }) {
  return (
    <div className={styles.stack} style={{ minWidth: 0 }}>
      <p>
        {stamp(r.start)} – {stamp(r.latest)} · {r.observed} bars · {r.sessions} UTC days ·{' '}
        {r.holdout} newer bars held out
      </p>
      {r.blocked && <p role="status">Alert check at evaluation time · {r.blocked}</p>}
      <p>
        Modeled round-trip cost per ounce · {r.cost === null ? 'Unavailable' : r.cost.toFixed(5)}{' '}
        USD
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {[
                'Setup',
                'Found',
                'Per day',
                'Scored',
                'Mean R',
                'Mean R at 2× cost',
                'Drawdown R',
                'Longest losing streak',
              ].map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.metrics.map((m) => (
              <tr key={m.kind}>
                <td>{name(m.kind)}</td>
                <td>{m.occurrences}</td>
                <td>{number(m.perSession)}</td>
                <td>{m.count}</td>
                <td>{number(m.expectancy)}</td>
                <td>{number(m.stress)}</td>
                <td>{m.count ? number(m.drawdown) : '—'}</td>
                <td>{m.count ? m.longest : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Scoring requires bid bars and verified calendar coverage. A dash means no scored result. R
        measures the modeled gain or loss relative to initial risk.
      </p>
      <details>
        <summary>Setup results and exclusions ({r.setups.length})</summary>
        <Events rows={[...r.setups].reverse()} />
      </details>
      <details>
        <summary>Candidate history ({r.audit.length})</summary>
        <Events rows={[...r.audit].reverse()} />
      </details>
      <small style={{ overflowWrap: 'anywhere' }}>
        {r.version} · Data fingerprint {r.fingerprint}
      </small>
    </div>
  );
}

export function SetupScanner({ id }: { id: string }) {
  const path = devicesPath + '/' + encodeURIComponent(id) + '/atc-001';
  const [alerts, setAlerts] = useState<EventRow[] | null>();
  const [report, setReport] = useState<Report>();
  const [cost, setCost] = useState('0');
  const [state, setState] = useState<'ready' | 'pending' | 'failed'>('ready');
  useEffect(() => {
    let stopped = false;
    let timer: number;
    const controller = new AbortController();
    async function refresh() {
      try {
        if (!document.hidden) {
          const rows = await api.get<EventRow[]>(path + '/alerts', controller.signal);
          if (!stopped) setAlerts(rows);
        }
      } catch {
        if (!stopped) setAlerts(null);
      } finally {
        if (!stopped) timer = window.setTimeout(refresh, 15000);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [path]);
  async function evaluate() {
    setState('pending');
    setReport(undefined);
    try {
      setReport(await api.post<Report>(path, { extraCost: Number(cost) }));
      setState('ready');
    } catch {
      setState('failed');
    }
  }
  return (
    <section className={styles.stack} style={{ minWidth: 0, maxWidth: '100%' }}>
      <h3>ATC-001 · Cup and handle</h3>
      <div aria-live="polite">
        {alerts === null ? (
          'Alert history unavailable.'
        ) : !alerts ? (
          'Checking setup alerts…'
        ) : alerts.length ? (
          <>
            <strong>Recent demo alerts</strong>
            <Events rows={alerts} />
          </>
        ) : (
          'No recorded setup alerts for this terminal.'
        )}
      </div>
      <p>
        Evaluate up to 500 closed M5 bars. The newest 20% stay out of scoring. Entries use the next
        bid open plus current spread and added costs. Exits use a one-tick stop buffer, a 2R target
        and a 48-bar limit.
      </p>
      <div className={styles.row}>
        <label className="field">
          Extra round-trip cost (USD per ounce)
          <input
            className="input"
            type="number"
            min="0"
            max="100"
            step="any"
            value={cost}
            disabled={state === 'pending'}
            onChange={(e) => {
              setCost(e.target.value);
              setReport(undefined);
            }}
          />
        </label>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={state === 'pending' || !cost || !(+cost >= 0 && +cost <= 100)}
          onClick={evaluate}
        >
          {state === 'pending' ? 'Evaluating…' : 'Run historical evaluation'}
        </button>
      </div>
      {state === 'failed' && (
        <p role="alert">Evaluation unavailable. Check the terminal and try again.</p>
      )}
      {report && <Evaluation report={report} />}
    </section>
  );
}
