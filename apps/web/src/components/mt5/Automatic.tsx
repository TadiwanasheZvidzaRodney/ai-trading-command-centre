'use client';
import { useState, type ReactNode } from 'react';
import useSWR from 'swr';
import { api, ApiError } from '../../lib/api';
import { devicesPath } from '../../lib/mt5';
import { useDevices } from './useDevices';
import { sessions } from '../Sessions';
type Review = {
  strategy: string;
  revision: number;
  initialRisk: number | null;
  setup: boolean;
  risk: boolean;
  discipline: boolean;
  note: string;
};
type Trade = {
  id: string;
  position: string;
  side: string;
  symbol: string;
  opened: number;
  closed: number;
  utc: number | null;
  net: string;
  fees: string;
  swap: string;
  entry: string;
  exit: string;
  volume: string;
  news: string | null;
  review: Review | null;
  netR: number | null;
};
type Book = { currency: string; received: string; trades: Trade[] };
export function batches<T>(rows: T[]) {
  return Array.from({ length: Math.ceil(rows.length / 30) }, (_, n) =>
    rows.slice(n * 30, n * 30 + 30),
  );
}
export function Automatic({ owner, children }: { owner: string; children: ReactNode }) {
  const { devices, error } = useDevices();
  const [selected, select] = useState(() =>
    typeof window === 'undefined'
      ? ''
      : (new URLSearchParams(window.location.hash.split('?')[1]).get('device') ?? ''),
  );
  const active = devices?.filter((d) => d.state !== 'revoked') ?? [];
  const id = selected || active[0]?.id;
  return (
    <section className="card desk-panel challenge">
      <div className="desk-line">
        <h2>30-trade challenge</h2>
        <label>
          Source{' '}
          <select className="select" value={id ?? ''} onChange={(e) => select(e.target.value)}>
            {selected && selected !== 'manual' && !active.some((d) => d.id === selected) && (
              <option value={selected}>Terminal unavailable</option>
            )}
            {!active.length && <option value="">No demo terminal</option>}
            {active.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} · {d.id.slice(-6)}
              </option>
            ))}
            <option value="manual">Manual log</option>
          </select>
        </label>
      </div>
      {id === 'manual' ? (
        children
      ) : error ? (
        <p>Terminal status unavailable</p>
      ) : id && active.some((d) => d.id === id) ? (
        <Rounds owner={owner} key={id} id={id} />
      ) : (
        <p>
          {selected
            ? 'Selected terminal unavailable. Choose another source.'
            : 'Pair a demo terminal or select Manual log.'}
        </p>
      )}
    </section>
  );
}
function Rounds({ id, owner }: { id: string; owner: string }) {
  const path = devicesPath + '/' + id + '/reviews';
  const { data, error, mutate } = useSWR([path, owner], () => api.get<Book>(path), {
    refreshInterval: 30000,
  });
  const [selected, set] = useState(-1);
  const [edit, show] = useState<Trade | null>(null);
  const [message, say] = useState('');
  const [saving, busy] = useState(false);
  if (error)
    return (
      <p role="alert">
        {error instanceof ApiError ? error.message : 'Sync unavailable.'}{' '}
        <button className="btn" onClick={() => void mutate()}>
          Retry
        </button>
      </p>
    );
  if (!data) return <p>Matching positions to deals…</p>;
  const groups = batches(data.trades);
  const index = selected < 0 || selected >= groups.length ? groups.length - 1 : selected;
  const rows = groups[index] ?? [];
  const reviewed = rows.filter((t) => t.review);
  const rated = rows.filter((t) => t.netR !== null);
  const rate = (n: number, d: number) => (d ? Math.round((n * 100) / d) + '%' : '—');
  return (
    <>
      <p className="hint">
        Closed positions in account history · {data.currency} · Synced{' '}
        {new Date(data.received).toLocaleString()}. Manual entries are separate.
      </p>
      {groups.length > 1 && (
        <label>
          Compare rounds
          <select
            className="select"
            value={index}
            onChange={(e) => {
              set(+e.target.value);
              show(null);
            }}
          >
            {groups.map((g, i) => (
              <option key={i} value={i}>
                Round {i + 1} · {g.length}/30 ·{' '}
                {rate(g.filter((t) => Number(t.net) > 0).length, g.length)} wins
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="desk-line">
        <strong>Round {index + 1 || 1}</strong>
        <strong>{rows.length} / 30</strong>
      </div>
      <progress aria-label="Closed trades" max={30} value={rows.length} />
      <div className="review-stats">
        {Object.entries({
          'Net P&L': rows.reduce((s, t) => s + Number(t.net), 0).toFixed(2),
          'Win rate': rate(rows.filter((t) => Number(t.net) > 0).length, rows.length),
          'Pending reviews': rows.length - reviewed.length,
          'Setup followed': rate(reviewed.filter((t) => t.review?.setup).length, reviewed.length),
          Discipline: rate(reviewed.filter((t) => t.review?.discipline).length, reviewed.length),
          ['Avg R · ' + rated.length]: rated.length
            ? (rated.reduce((s, t) => s + (t.netR ?? 0), 0) / rated.length).toFixed(2)
            : '—',
        }).map(([label, v]) => (
          <div key={label}>
            {label}
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      {!rows.length && <p>Waiting for the first full close.</p>}
      {message && <span role="status">{message}</span>}
      {rows
        .slice()
        .reverse()
        .map((t) => (
          <div className="review-row" key={t.id}>
            <div>
              <strong>
                {t.symbol} · {t.side} · {Number(t.net).toFixed(2)} {data.currency}
              </strong>
              <br />
              <span>
                #{t.position} · {Number(t.volume)} lots · {Number(t.entry)} → {Number(t.exit)} ·{' '}
                {Math.floor((t.closed - t.opened) / 60000)} min
              </span>
              <br />
              <span>
                Fees {Number(t.fees)} · Swap {Number(t.swap)} ·{' '}
                {t.netR === null ? 'R unknown' : t.netR.toFixed(2) + 'R'}
              </span>
              <br />
              <span>
                {t.utc === null
                  ? 'Entry time unverified'
                  : new Date(t.utc).toLocaleString('en-GB', { timeZone: 'Africa/Harare' }) +
                    ' CAT · ' +
                    (sessions(t.utc)
                      .filter((r) => r.active)
                      .map((r) => r.name)
                      .join(' + ') || 'Outside sessions')}{' '}
                · {t.news ?? 'Outside USD blackout'}
              </span>
            </div>
            <button
              className="btn"
              disabled={saving}
              onClick={() => {
                show(t);
                say('');
              }}
            >
              {t.review ? 'Edit review' : 'Review trade'}
            </button>
            {edit?.id === t.id && (
              <form
                style={{ width: '100%' }}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  busy(true);
                  try {
                    await api.post(path, {
                      id: t.id,
                      revision: edit.review?.revision ?? 0,
                      strategy: f.get('strategy'),
                      initialRisk: f.get('initial') ? Number(f.get('initial')) : null,
                      setup: f.has('setup'),
                      risk: f.has('risk'),
                      discipline: f.has('discipline'),
                      note: f.get('note'),
                    });
                    show(null);
                    await mutate();
                    say('Review saved');
                  } catch (e) {
                    say(e instanceof ApiError ? e.message : 'Save failed. Check connection.');
                  } finally {
                    busy(false);
                  }
                }}
              >
                <label>
                  Strategy
                  <input
                    className="input"
                    required
                    name="strategy"
                    maxLength={80}
                    defaultValue={edit.review?.strategy}
                  />
                </label>
                <label>
                  Initial risk ({data.currency})
                  <input
                    className="input"
                    type="number"
                    step="any"
                    min="0.00000001"
                    name="initial"
                    defaultValue={edit.review?.initialRisk ?? ''}
                  />
                </label>
                {(['setup', 'risk', 'discipline'] as const).map((k, i) => (
                  <label key={k}>
                    <input type="checkbox" name={k} defaultChecked={edit.review?.[k]} />{' '}
                    {['Setup followed', 'Risk respected', 'Stayed disciplined'][i]}
                  </label>
                ))}
                <label>
                  Lessons
                  <input
                    className="input"
                    name="note"
                    maxLength={500}
                    defaultValue={edit.review?.note}
                  />
                </label>
                <div>
                  <button disabled={saving} className="btn btn-primary">
                    Save review
                  </button>{' '}
                  <button
                    disabled={saving}
                    type="button"
                    className="btn"
                    onClick={() => show(null)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        ))}
    </>
  );
}
