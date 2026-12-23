'use client';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useAuthStatus } from '../../lib/hooks';
import { devicesPath } from '../../lib/mt5';
import { useDevices } from './useDevices';

type Position = {
  ticket: string;
  positionId: string;
  symbol: string;
  side: string;
  volume: string;
  open: string;
  current: string;
  profit: string;
  swap: string;
};
type Deal = Omit<Position, 'side' | 'open' | 'current'> & {
  type: string;
  entry: string;
  brokerTimeMs: number;
  order: string;
  commission: string;
  price: string;
  fee: string;
};
type Report = {
  snapshot: {
    observedAtUtc: string;
    currency: string;
    mode: string;
    balance: string;
    equity: string;
    margin: string;
    freeMargin: string;
    positions: Position[];
    through: number;
    total: number;
  };
  deals: Deal[];
  totals: { count: number; netChange: string; cashFlow: string };
};
const format = (value: string) => value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
function Grid({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row[0]}>
              {row.map((v, i) => (
                <td key={headers[i]} style={{ whiteSpace: 'nowrap' }}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Statement({ report }: { report: Report }) {
  const { snapshot: s, deals, totals } = report;
  return (
    <>
      <section className="card">
        <div className="card-body">
          <span className="pill accent">
            {s.currency} · {s.mode.replace('ACCOUNT_MARGIN_MODE_', '').replace('RETAIL_', '')}
          </span>
          <p>Snapshot taken {s.observedAtUtc} · Refresh to check for changes.</p>
          <Grid
            headers={['Balance', 'Equity', 'Margin', 'Free margin']}
            rows={[[s.balance, s.equity, s.margin, s.freeMargin].map(format)]}
          />
          <h3>Open positions ({s.positions.length})</h3>
          {s.positions.length > 0 && (
            <Grid
              headers={[
                'Ticket',
                'Position ID',
                'Symbol',
                'Side',
                'Lots',
                'Open',
                'Current',
                'Profit',
                'Swap',
              ]}
              rows={s.positions.map((p) => [
                p.ticket,
                p.positionId,
                p.symbol,
                p.side.replace('POSITION_TYPE_', ''),
                ...[p.volume, p.open, p.current, p.profit, p.swap].map(format),
              ])}
            />
          )}
        </div>
      </section>
      <section className="card">
        <div className="card-body">
          <h3>Demo deals · {totals.count}</h3>
          {s.through < s.total ? (
            <p role="status">
              Importing history · {s.through} of {s.total} processed
            </p>
          ) : totals.count !== s.total ? (
            <p role="alert">
              Stored deal count differs from terminal history. Check the broker statement.
            </p>
          ) : null}
          <p>
            Net change {format(totals.netChange)} {s.currency} · Includes net deposits and
            withdrawals of {format(totals.cashFlow)} {s.currency}
          </p>
          {deals.length > 0 && (
            <Grid
              headers={[
                'Deal',
                'Broker time',
                'Symbol',
                'Type',
                'Entry',
                'Order',
                'Position ID',
                'Lots',
                'Price',
                'Profit',
                'Commission',
                'Swap',
                'Fee',
              ]}
              rows={deals.map((d) => [
                d.ticket,
                new Date(d.brokerTimeMs).toISOString().slice(0, -1).replace('T', ' '),
                d.symbol || '—',
                d.type.replace('DEAL_TYPE_', ''),
                d.positionId === '0' ? '—' : d.entry.replace('DEAL_ENTRY_', ''),
                d.order,
                d.positionId,
                ...[d.volume, d.price, d.profit, d.commission, d.swap, d.fee].map(format),
              ])}
            />
          )}
        </div>
      </section>
    </>
  );
}

function Ledger({ id }: { id: string }) {
  const [page, setPage] = useState(0);
  const [version, refresh] = useState(0);
  const [data, setData] = useState<Report | null | 'error'>();
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let active = true;
    api
      .get<Report | { snapshot: null }>(
        devicesPath + '/' + id + '/journal?page=' + page,
        controller.signal,
      )
      .then((r) => {
        if (active) setData(r.snapshot ? r : null);
      })
      .catch(() => {
        if (active) setData('error');
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [id, page, version]);
  function load(n: number) {
    setData(undefined);
    setPage(n);
    refresh((v) => v + 1);
  }
  return (
    <>
      <div className="hero-badges">
        <button className="btn btn-secondary" onClick={() => load(0)}>
          Refresh journal
        </button>
        {page > 0 && (
          <button className="btn" onClick={() => load(page - 1)}>
            Newer
          </button>
        )}
        {data && data !== 'error' && data.totals.count > (page + 1) * 50 && (
          <button className="btn" onClick={() => load(page + 1)}>
            Older
          </button>
        )}
      </div>
      {data === undefined ? (
        <p role="status">Loading demo journal…</p>
      ) : data === 'error' ? (
        <p role="alert">Journal unavailable. Check the session and retry.</p>
      ) : data === null ? (
        <p>
          No snapshots yet. To share positions and deals across the entire demo account, enable
          EnableUpload and EnableJournal in the Observer EA.
        </p>
      ) : (
        <Statement report={data} />
      )}
    </>
  );
}
function Devices() {
  const { devices, error } = useDevices();
  const [id, select] = useState('');
  if (error) return <p>MT5 connection unavailable. Check your session and Observer settings.</p>;
  if (!devices) return <p>Checking paired devices…</p>;
  const device = devices.find((d) => d.id === id) ?? devices[0];
  if (!device) return <p>Pair a demo Observer in MT5 connections to get started.</p>;
  return (
    <>
      <label>
        Demo device{' '}
        <select value={device.id} onChange={(e) => select(e.target.value)}>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} · {d.state}
            </option>
          ))}
        </select>
      </label>
      <Ledger key={device.id} id={device.id} />
    </>
  );
}
export function DemoJournal() {
  const { data } = useAuthStatus();
  return (
    <div className="page">
      <section className="hero">
        <div>
          <span className="pill accent">MT5 demo</span>
          <h2>Broker journal</h2>
          <p>Read-only account snapshots and deal history. Paper results stay separate.</p>
        </div>
      </section>
      {data?.mode === 'session' && data.authenticated && data.user ? (
        <Devices key={data.user.id} />
      ) : (
        <p>A signed-in session is required.</p>
      )}
    </div>
  );
}
